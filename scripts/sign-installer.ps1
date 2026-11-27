#requires -Version 5.1
<#
.SYNOPSIS
  Sign a Mini Browser NSIS installer and keep release manifests consistent.

.DESCRIPTION
  Default mode uses a local self-signed code signing certificate created by
  New-SelfSignedCertificate and stored in Cert:\CurrentUser\My. Its PFX and
  DPAPI-encrypted password live outside the repository at
  %USERPROFILE%\.minibrowser-signing\.

  A self-signed certificate is only suitable for internal testing. Public
  distribution still needs an OV/EV code signing certificate from a CA; use
  -Mode pfx with the real PFX afterwards.

  After signing, the script updates release/manifest.json, release/latest.json
  and any mirrored installer under %APPDATA%\omnibox-queryparser so that hash
  based rollback/update checks remain valid.

.EXAMPLE
  .\scripts\sign-installer.ps1
  Signs the installer referenced by release/latest.json.

.EXAMPLE
  .\scripts\sign-installer.ps1 -Installer .\release\MiniBrowser-0.1.76-20261127133930-nsis.exe

.EXAMPLE
  .\scripts\sign-installer.ps1 -Mode store -Thumbprint A43D...
  Uses a certificate already installed in Cert:\CurrentUser\My (hardware token
  or cloud signing client). No self-trust import is performed.

.EXAMPLE
  .\scripts\sign-installer.ps1 -Mode pfx -PfxPath C:\certs\real.pfx -PfxPassword $secure -TimestampServer http://timestamp.digicert.com
  Legacy PFX mode; modern CA-issued keys are usually non-exportable.

.EXAMPLE
  .\scripts\sign-installer.ps1 -ManifestsOnly -Installer .\release\already-signed.exe
  Only refresh release hashes after signing with a vendor's own tool.
#>
param(
  [string]$Installer,
  [string]$ReleaseDir,
  [ValidateSet('local', 'store', 'pfx')][string]$Mode = 'local',
  [switch]$ManifestsOnly,
  [string]$Thumbprint,
  [string]$PfxPath,
  [System.Security.SecureString]$PfxPassword,
  [string]$TimestampServer,
  [switch]$SkipManifestUpdate
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
if (-not $ReleaseDir) { $ReleaseDir = Join-Path $Root 'release' }
$SigningDir = Join-Path $env:USERPROFILE '.minibrowser-signing'

function Convert-PlainToSecureString {
  param([Parameter(Mandatory = $true)][string]$Text)
  $secure = New-Object System.Security.SecureString
  foreach ($ch in $Text.ToCharArray()) { $secure.AppendChar($ch) }
  return $secure
}

function Ensure-LocalTrust {
  param([System.Security.Cryptography.X509Certificates.X509Certificate2]$Certificate)
  # Set-AuthenticodeSignature validates the chain, so a self-signed cert must be
  # in the current user's Root and TrustedPublisher stores before signing.
  foreach ($name in @(
      [System.Security.Cryptography.X509Certificates.StoreName]::Root,
      [System.Security.Cryptography.X509Certificates.StoreName]::TrustedPublisher
    )) {
    $path = "Cert:\CurrentUser\$name\$($Certificate.Thumbprint)"
    if (Test-Path $path) { continue }
    $store = New-Object System.Security.Cryptography.X509Certificates.X509Store(
      $name, [System.Security.Cryptography.X509Certificates.StoreLocation]::CurrentUser)
    $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
    try { $store.Add($Certificate) } finally { $store.Close() }
  }
}

function Get-LocalCertificate {
  $configPath = Join-Path $SigningDir 'cert.json'
  if (-not (Test-Path $configPath)) {
    throw "Missing $configPath. Create the local signing certificate first."
  }
  $cfg = Read-Json -Path $configPath
  $thumbprint = [string]$cfg.thumbprint
  $cert = Get-Item -Path "Cert:\CurrentUser\My\$thumbprint" -ErrorAction SilentlyContinue
  if (-not $cert) {
    if (-not (Test-Path $cfg.pfx)) { throw "Missing PFX: $($cfg.pfx)" }
    $encrypted = (Get-Content -Path $cfg.secret -Raw -Encoding UTF8).Trim()
    $password = ConvertTo-SecureString -String $encrypted
    $cert = Import-PfxCertificate -FilePath $cfg.pfx -Password $password -CertStoreLocation 'Cert:\CurrentUser\My'
  }
  Ensure-LocalTrust -Certificate $cert
  return $cert
}

function Get-StoreCertificate {
  if (-not $Thumbprint) {
    $configPath = Join-Path $SigningDir 'cert.json'
    if (Test-Path $configPath) {
      $Thumbprint = [string](Read-Json -Path $configPath).thumbprint
    }
  }
  if (-not $Thumbprint) { throw '-Mode store requires -Thumbprint (or cert.json).' }
  $Thumbprint = $Thumbprint -replace '\s', ''
  $cert = Get-Item -Path "Cert:\CurrentUser\My\$Thumbprint" -ErrorAction SilentlyContinue
  if (-not $cert) { throw "Certificate not found in CurrentUser\My: $Thumbprint" }

  # Fail fast on certificates that cannot sign, e.g. a CA root or a public
  # certificate without a private key. Cloud signing clients (SimplySign,
  # hardware tokens) expose the key through a KSP/CSP, so HasPrivateKey stays
  # true while the key itself is never exportable.
  if (-not $cert.HasPrivateKey) {
    throw "Certificate has no private key (not a signing certificate): $($cert.Subject)"
  }
  $now = Get-Date
  if ($cert.NotAfter -lt $now -or $cert.NotBefore -gt $now) {
    throw "Certificate is outside its validity window: $($cert.NotBefore) .. $($cert.NotAfter)"
  }
  $eku = @($cert.EnhancedKeyUsageList | ForEach-Object { [string]$_.ObjectId })
  if ($eku.Count -and ($eku -notcontains '1.3.6.1.5.5.7.3.3') -and ($eku -notcontains '2.5.29.37.0')) {
    throw "Certificate lacks code signing EKU (1.3.6.1.5.5.7.3.3): $($cert.Subject)"
  }
  Write-Host "Store certificate: $($cert.Subject) (key via KSP/CSP, not exportable)"
  return $cert
}

function Get-PfxCertificateFromUser {
  if (-not $PfxPath -or -not (Test-Path $PfxPath)) {
    throw '-Mode pfx requires an existing -PfxPath.'
  }
  if (-not $PfxPassword) {
    $envPassword = $env:MB_SIGN_PFX_PASSWORD
    if (-not $envPassword) { throw 'Provide -PfxPassword or set MB_SIGN_PFX_PASSWORD.' }
    $PfxPassword = Convert-PlainToSecureString -Text $envPassword
  }
  return Import-PfxCertificate -FilePath $PfxPath -Password $PfxPassword -CertStoreLocation 'Cert:\CurrentUser\My'
}

function Resolve-InstallerPath {
  param([string]$Candidate)
  if ($Candidate) {
    if (-not (Test-Path $Candidate)) { throw "Installer not found: $Candidate" }
    return (Resolve-Path $Candidate).Path
  }
  $latestPath = Join-Path $ReleaseDir 'latest.json'
  if (-not (Test-Path $latestPath)) { throw 'Missing release/latest.json; pass -Installer explicitly.' }
  $latest = Read-Json -Path $latestPath
  $candidate = $latest.installerPath
  if (-not $candidate -or -not (Test-Path $candidate)) {
    $candidate = Join-Path $ReleaseDir ([string]$latest.installerFile)
  }
  if (-not (Test-Path $candidate)) { throw "Installer not found: $candidate" }
  return (Resolve-Path $candidate).Path
}

function Get-Sha256 {
  param([string]$Path)
  return (Get-FileHash -Algorithm SHA256 -Path $Path).Hash.ToLowerInvariant()
}

function Read-Json {
  param([string]$Path)
  # Windows PowerShell 5.1 treats BOM-less UTF8 as ANSI; .NET avoids that trap.
  $text = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
  return ConvertFrom-Json -InputObject $text
}

function Write-Json {
  param([string]$Path, [object]$Value)
  $json = $Value | ConvertTo-Json -Depth 12
  [System.IO.File]::WriteAllText($Path, $json + "`n", (New-Object System.Text.UTF8Encoding($false)))
}

function Update-ReleaseManifests {
  param([string]$InstallerPath, [string]$OldHash, [string]$NewHash, [long]$NewSize)
  $name = Split-Path -Leaf $InstallerPath
  $changes = @()

  $manifestPath = Join-Path $ReleaseDir 'manifest.json'
  if (Test-Path $manifestPath) {
    $manifest = Read-Json -Path $manifestPath
    foreach ($entry in $manifest.entries) {
      if ([string]$entry.file -eq $name) {
        $entry.sha256 = $NewHash
        $entry.size = $NewSize
        $changes += 'manifest.json'
      }
    }
    if ($changes.Count) { Write-Json -Path $manifestPath -Value $manifest }
  }

  $latestPath = Join-Path $ReleaseDir 'latest.json'
  if (Test-Path $latestPath) {
    $latest = Read-Json -Path $latestPath
    if ([string]$latest.file -eq $name -or [string]$latest.installerFile -eq $name) {
      $latest.sha256 = $NewHash
      $latest.size = $NewSize
      Write-Json -Path $latestPath -Value $latest
      $changes += 'latest.json'
    }
  }

  $mirrorDirs = @(
    (Join-Path $env:APPDATA 'omnibox-queryparser\updates\installers')
  )
  foreach ($dir in $mirrorDirs) {
    $mirror = Join-Path $dir $name
    if (-not (Test-Path $mirror)) { continue }
    # Only replace a mirror that still matches the pre-signing hash.
    if ((Get-Sha256 $mirror) -ne $OldHash) {
      Write-Warning "Mirror skipped (hash drift): $mirror"
      continue
    }
    Copy-Item -Path $InstallerPath -Destination $mirror -Force
    if ((Get-Sha256 $mirror) -ne $NewHash) { throw "Mirror verification failed: $mirror" }
    $changes += $mirror
  }
  return $changes
}

$installer = Resolve-InstallerPath -Candidate $Installer
$oldHash = Get-Sha256 $installer

if ($ManifestsOnly) {
  $newHash = Get-Sha256 $installer
  $newSize = (Get-Item $installer).Length
  $changes = Update-ReleaseManifests -InstallerPath $installer -OldHash $oldHash -NewHash $newHash -NewSize $newSize
  Write-Host "Manifests refreshed for $installer"
  Write-Host "SHA256: $newHash"
  if ($changes.Count) { Write-Host "Updated: $($changes -join ', ')" }
  return
}

$cert = if ($Mode -eq 'local') { Get-LocalCertificate }
elseif ($Mode -eq 'store') { Get-StoreCertificate }
else { Get-PfxCertificateFromUser }

$signArgs = @{
  FilePath      = $installer
  Certificate   = $cert
  HashAlgorithm = 'SHA256'
}
if ($TimestampServer) { $signArgs.TimestampServer = $TimestampServer }
$signed = Set-AuthenticodeSignature @signArgs
if ($signed.Status -ne 'Valid') {
  throw "Signing failed: $($signed.Status) / $($signed.StatusMessage)"
}

$newHash = Get-Sha256 $installer
$newSize = (Get-Item $installer).Length
Write-Host "Signed: $installer"
Write-Host "Subject: $($cert.Subject)"
Write-Host "Expires: $($cert.NotAfter.ToString('yyyy-MM-dd'))"
Write-Host "SHA256: $newHash"

if (-not $SkipManifestUpdate) {
  $changes = Update-ReleaseManifests -InstallerPath $installer -OldHash $oldHash -NewHash $newHash -NewSize $newSize
  if ($changes.Count) { Write-Host "Updated: $($changes -join ', ')" }
  else { Write-Host 'No manifest entry matched this installer.' }
}

if ($cert.NotAfter -lt (Get-Date).AddMonths(3)) {
  Write-Warning 'Certificate expires within 3 months; renew before the next release.'
}
