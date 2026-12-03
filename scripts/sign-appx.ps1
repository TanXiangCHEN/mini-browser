<#
.SYNOPSIS
  用本机代码签名证书给 MSIX / AppX 打样包签名，并回写 release/store-build.json 的哈希与签名者。

.DESCRIPTION
  默认读取 release/store-build.json 指向的 .appx，使用
  %USERPROFILE%\.minibrowser-signing\cert.json 中的指纹从证书库取证书。
  支持两种证书来源：
    1) -Thumbprint：证书已装入当前用户或本机证书库（OV / EV / 硬件令牌 KSP 均可）；
    2) -PfxPath + -PfxPassword：临时从 .pfx 导入后取指纹（OV 证书常见交付形式）。
  签名前会校验 manifest 的 Publisher 与证书 Subject 完全一致——这是 MSIX 的硬要求，
  不一致即使签名成功也无法 sideload 安装。

  仅用于本地 sideload / 打样；正式上架 Microsoft Store 由微软重签，不需要此脚本。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\sign-appx.ps1
  powershell -ExecutionPolicy Bypass -File .\scripts\sign-appx.ps1 -Thumbprint A43D...
  powershell -ExecutionPolicy Bypass -File .\scripts\sign-appx.ps1 -PfxPath ~\ov-code-signing.pfx -PfxPassword "<pwd>" -TimestampServer http://timestamp.digicert.com

.NOTES
  OV 证书强烈建议配合 -TimestampServer：加时间戳后，即便证书到期，历史签名仍被信任。
#>
param(
  [string]$Appx,
  [string]$Thumbprint,
  [string]$PfxPath,
  [string]$PfxPassword,
  [ValidateSet('CurrentUser', 'LocalMachine')]
  [string]$StoreLocation = 'CurrentUser',
  [string]$SignTool,
  [string]$TimestampServer,
  [switch]$SkipMetaUpdate,
  [switch]$SkipPublisherCheck
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$ReleaseDir = Join-Path $Root 'release'
$SigningDir = Join-Path $env:USERPROFILE '.minibrowser-signing'
$MetaPath = Join-Path $ReleaseDir 'store-build.json'
$Utf8 = New-Object System.Text.UTF8Encoding($false)

function Read-Json([string]$Path) {
  if (-not (Test-Path $Path)) { throw "Missing JSON: $Path" }
  return ConvertFrom-Json -InputObject ([System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8))
}

function Write-Json([string]$Path, [object]$Value) {
  $json = $Value | ConvertTo-Json -Depth 12
  [System.IO.File]::WriteAllText($Path, $json + "`n", $Utf8)
}

function Set-MetaProp([object]$Obj, [string]$Name, $Value) {
  # PowerShell 5.1 的 ConvertFrom-Json 返回 PSCustomObject，不能直接用 $obj.x = ... 新增属性
  if ($null -eq $Obj.PSObject.Properties[$Name]) {
    $Obj | Add-Member -NotePropertyName $Name -NotePropertyValue $Value
  } else {
    $Obj.$Name = $Value
  }
}

function Convert-PlainToSecureString([string]$Text) {
  $secure = New-Object System.Security.SecureString
  foreach ($ch in $Text.ToCharArray()) { $secure.AppendChar($ch) }
  return $secure
}

function Assert-SigningCertificate([object]$Cert) {
  if (-not $Cert.HasPrivateKey) {
    throw "Certificate has no private key (not a signing certificate): $($Cert.Subject)"
  }
  $now = Get-Date
  if ($Cert.NotAfter -lt $now -or $Cert.NotBefore -gt $now) {
    throw "Certificate outside validity window: $($Cert.NotBefore) .. $($Cert.NotAfter)"
  }
  $eku = @($Cert.EnhancedKeyUsageList | ForEach-Object { [string]$_.ObjectId })
  if ($eku.Count -and ($eku -notcontains '1.3.6.1.5.5.7.3.3') -and ($eku -notcontains '2.5.29.37.0')) {
    throw "Certificate lacks code signing EKU (1.3.6.1.5.5.7.3.3): $($Cert.Subject)"
  }
}

function Resolve-Certificate {
  # 来源 1：从 pfx 临时导入（OV 证书常见交付形式）
  if ($PfxPath) {
    if (-not (Test-Path $PfxPath)) { throw "PfxPath not found: $PfxPath" }
    if (-not $PfxPassword) { $PfxPassword = $env:MB_SIGN_PFX_PASSWORD }
    if (-not $PfxPassword) { throw 'Provide -PfxPassword or set MB_SIGN_PFX_PASSWORD.' }
    $secure = Convert-PlainToSecureString -Text $PfxPassword
    $store = "Cert:\$StoreLocation\My"
    $cert = Import-PfxCertificate -FilePath $PfxPath -Password $secure -CertStoreLocation $store
    "PfxImported=$($cert.Thumbprint) -> $store"
    return $cert
  }

  # 来源 2：证书已在库中，用指纹取
  if (-not $Thumbprint) {
    $cfgPath = Join-Path $SigningDir 'cert.json'
    if (-not (Test-Path $cfgPath)) {
      throw "No certificate source: pass -Thumbprint / -PfxPath or create $cfgPath"
    }
    $Thumbprint = [string](Read-Json $cfgPath).thumbprint
  }
  $Thumbprint = $Thumbprint -replace '\s', ''
  $store = "Cert:\$StoreLocation\My"
  $cert = Get-Item -Path "$store\$Thumbprint" -ErrorAction SilentlyContinue
  if (-not $cert) { throw "Certificate not found in ${store}: $Thumbprint" }
  return $cert
}

function Get-AppxPublisher([string]$Path, [string]$Tool) {
  # 用 SDK 的 makeappx 解出 AppxManifest.xml 读 Publisher；不可用则返回 $null 让 signtool 兜底校验
  if (-not $Tool -or -not (Test-Path $Tool)) { return $null }
  $maker = Join-Path (Split-Path -Parent $Tool) 'makeappx.exe'
  if (-not (Test-Path $maker)) { return $null }
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('mb-appx-probe-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  try {
    & $maker unpack /p $Path /d $tmp /l | Out-Null
    $manifest = Join-Path $tmp 'AppxManifest.xml'
    if (-not (Test-Path $manifest)) { return $null }
    $xml = [System.IO.File]::ReadAllText($manifest, [System.Text.Encoding]::UTF8)
    $m = [regex]::Match($xml, '<Identity\b[^>]*\bPublisher="([^"]+)"')
    if ($m.Success) { return $m.Groups[1].Value }
    return $null
  } catch {
    return $null
  } finally {
    Remove-Item -Recurse -Force -Path $tmp -ErrorAction SilentlyContinue
  }
}

$meta = $null
if (Test-Path $MetaPath) { $meta = Read-Json $MetaPath }

if (-not $Appx) {
  if (-not $meta -or -not $meta.appx) { throw "No Appx specified and $MetaPath has no appx field." }
  $Appx = Join-Path $ReleaseDir ([string]$meta.appx)
}
if (-not (Test-Path $Appx)) { throw "Appx not found: $Appx" }

# AppX/MSIX 必须用 SignTool（PowerShell 的 Set-AuthenticodeSignature 会因 SIP_SUBJECTINFO 失败）。
# electron-builder 自带的 winCodeSign-2.6.0 signtool 在本机 Windows build 26200 上签 AppX
# 会报「A required function is not present」，故优先用 Windows SDK 10.0.26100 工具。
if (-not $SignTool) {
  $preferred = Join-Path $SigningDir 'sdk-tools\10.0.26100.1\bin\10.0.26100.0\x64\signtool.exe'
  if (Test-Path $preferred) { $SignTool = $preferred }
  else {
    $cmd = Get-Command signtool.exe -ErrorAction SilentlyContinue
    if ($cmd) { $SignTool = $cmd.Source }
  }
}
if (-not $SignTool -or -not (Test-Path $SignTool)) {
  throw "SignTool not found. Install Windows SDK 10.0.26100 signing tools or pass -SignTool."
}

$cert = Resolve-Certificate
Assert-SigningCertificate $cert
$Thumbprint = $cert.Thumbprint
"Signer=$($cert.Subject)"
"Issuer=$($cert.Issuer)"
"ValidTo=$($cert.NotAfter.ToString('o'))"

# Publisher 一致性预检：MSIX 要求 manifest Publisher 与签名证书 Subject 逐字匹配。
if (-not $SkipPublisherCheck) {
  $appxPublisher = Get-AppxPublisher -Path $Appx -Tool $SignTool
  if ($appxPublisher) {
    $subject = [string]$cert.Subject
    # 规范化：去多余空白、统一大小写，忽略 RDN 顺序差异带来的空格噪声
    $norm = { param($s) ([string]$s -replace '\s*=\s*', '=' -replace '\s*,\s*', ',').Trim() }
    if ((& $norm $appxPublisher) -ne (& $norm $subject)) {
      throw "Publisher mismatch. Appx='$appxPublisher' vs cert Subject='$subject'. Update appx.publisher in electron-builder.store.yml to the cert Subject, then REBUILD the appx (publisher is baked into manifest at pack time)."
    }
    "PublisherCheck=OK ($appxPublisher)"
  } else {
    'PublisherCheck=SKIPPED (could not read manifest; signtool will validate)'
  }
}

$signArgs = @('sign', '/fd', 'SHA256', '/sha1', $Thumbprint)
if ($TimestampServer) { $signArgs += @('/tr', $TimestampServer, '/td', 'SHA256') }
$signArgs += $Appx
& $SignTool @signArgs
if ($LASTEXITCODE -ne 0) { throw "SignTool exited with $LASTEXITCODE" }
$result = Get-AuthenticodeSignature -FilePath $Appx
if ($result.Status -ne 'Valid') {
  throw "Signing failed: $($result.Status) — $($result.StatusMessage)"
}
"Signed=$Appx"
"Status=$($result.Status)"
"SignTool=$SignTool"

if (-not $SkipMetaUpdate -and $meta) {
  Set-MetaProp $meta 'signed' $true
  Set-MetaProp $meta 'signedAt' (Get-Date).ToUniversalTime().ToString('o')
  Set-MetaProp $meta 'signer' ([string]$cert.Subject)
  Set-MetaProp $meta 'issuer' ([string]$cert.Issuer)
  if ($TimestampServer) { Set-MetaProp $meta 'timestampServer' $TimestampServer }
  Set-MetaProp $meta 'sha256' (Get-FileHash -Algorithm SHA256 $Appx).Hash.ToLowerInvariant()
  Set-MetaProp $meta 'size' (Get-Item $Appx).Length
  Write-Json $MetaPath $meta
  "MetaUpdated=$MetaPath"
}
