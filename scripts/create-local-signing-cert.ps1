#requires -Version 5.1
<#
.SYNOPSIS
  Create a self-signed code signing certificate for internal Mini Browser builds.

.DESCRIPTION
  The certificate, PFX and DPAPI-encrypted password are stored outside the
  repository at %USERPROFILE%\.minibrowser-signing\. Nothing secret is written
  into the project. sign-installer.ps1 reads cert.json from the same place.

  WARNING: a self-signed certificate is not trusted by outside users. Public
  distribution requires an OV/EV certificate from a public CA.

.EXAMPLE
  .\scripts\create-local-signing-cert.ps1
#>
param(
  [int]$ValidYears = 3,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:USERPROFILE '.minibrowser-signing'
$configPath = Join-Path $dir 'cert.json'
$pfxPath = Join-Path $dir 'local-signing.pfx'
$secretPath = Join-Path $dir 'pfx.secret'

if ((Test-Path $configPath) -and -not $Force) {
  throw "$configPath already exists. Use -Force to replace the local signing certificate."
}
New-Item -ItemType Directory -Force -Path $dir | Out-Null

$subject = 'CN=Mini Browser Local Signing (Internal Testing)'
$cert = New-SelfSignedCertificate `
  -Type CodeSigningCert `
  -Subject $subject `
  -KeyUsage DigitalSignature `
  -KeySpec Signature `
  -KeyExportPolicy Exportable `
  -CertStoreLocation 'Cert:\CurrentUser\My' `
  -NotAfter (Get-Date).AddYears($ValidYears)

$plain = [Guid]::NewGuid().ToString('N')
$password = New-Object System.Security.SecureString
foreach ($ch in $plain.ToCharArray()) { $password.AppendChar($ch) }

Export-PfxCertificate -Cert $cert -FilePath $pfxPath -Password $password | Out-Null
$encrypted = ConvertFrom-SecureString -SecureString $password
Set-Content -Path $secretPath -Value $encrypted -Encoding UTF8

$meta = [ordered]@{
  type       = 'self-signed'
  subject    = $subject
  thumbprint = $cert.Thumbprint
  notAfter   = $cert.NotAfter.ToString('o')
  pfx        = $pfxPath
  secret     = $secretPath
  note       = 'Internal testing only; not trusted by public Windows clients.'
}
# Node tooling reads these files as UTF8 without BOM.
[System.IO.File]::WriteAllText(
  $configPath,
  ($meta | ConvertTo-Json -Depth 4) + "`n",
  (New-Object System.Text.UTF8Encoding($false)))

Write-Host "Created: $($cert.Subject)"
Write-Host "Thumbprint: $($cert.Thumbprint)"
Write-Host "Expires: $($cert.NotAfter.ToString('yyyy-MM-dd'))"
Write-Host "Files: $dir"
