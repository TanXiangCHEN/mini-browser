<#
.SYNOPSIS
  用本机证书给 MSIX 打样包签名，并回写 release/store-build.json 的哈希。

.DESCRIPTION
  默认读取 release/store-build.json 指向的 .appx，使用
  %USERPROFILE%\.minibrowser-signing\cert.json 中的指纹从 CurrentUser\My 取证书。
  仅用于本地 sideload / 打样；正式商店提交由微软重签，不需要此脚本。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\sign-appx.ps1
  powershell -ExecutionPolicy Bypass -File .\scripts\sign-appx.ps1 -Appx .\release\Foo.appx -Thumbprint ABCD...
#>
param(
  [string]$Appx,
  [string]$Thumbprint,
  [string]$SignTool,
  [string]$TimestampServer,
  [switch]$SkipMetaUpdate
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

$meta = $null
if (Test-Path $MetaPath) { $meta = Read-Json $MetaPath }

if (-not $Appx) {
  if (-not $meta -or -not $meta.appx) { throw "No Appx specified and $MetaPath has no appx field." }
  $Appx = Join-Path $ReleaseDir ([string]$meta.appx)
}
if (-not (Test-Path $Appx)) { throw "Appx not found: $Appx" }

if (-not $Thumbprint) {
  $cfgPath = Join-Path $SigningDir 'cert.json'
  $cfg = Read-Json $cfgPath
  $Thumbprint = [string]$cfg.thumbprint
}
$cert = Get-Item -Path "Cert:\CurrentUser\My\$Thumbprint" -ErrorAction SilentlyContinue
if (-not $cert) { throw "Certificate not found in CurrentUser\My: $Thumbprint" }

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
  Set-MetaProp $meta 'sha256' (Get-FileHash -Algorithm SHA256 $Appx).Hash.ToLowerInvariant()
  Set-MetaProp $meta 'size' (Get-Item $Appx).Length
  Write-Json $MetaPath $meta
  "MetaUpdated=$MetaPath"
}
