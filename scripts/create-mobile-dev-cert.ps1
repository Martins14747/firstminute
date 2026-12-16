param(
  [Parameter(Mandatory = $true)]
  [string]$LanIp,
  [string]$OutputDirectory = (Join-Path $env:LOCALAPPDATA 'FirstMinute\mobile-dev')
)

$parsedIp = $null
if (-not [System.Net.IPAddress]::TryParse($LanIp, [ref]$parsedIp)) {
  throw 'LanIp must be an IPv4 or IPv6 address.'
}

New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
$pfxPath = Join-Path $OutputDirectory 'firstminute-mobile-dev.pfx'
$certPath = Join-Path $OutputDirectory 'firstminute-mobile-dev.cer'
$passwordPath = Join-Path $OutputDirectory 'firstminute-mobile-dev-password.txt'
$subject = "CN=FirstMinute local development ($LanIp)"

$certificate = New-SelfSignedCertificate `
  -Type Custom `
  -Subject $subject `
  -CertStoreLocation 'Cert:\CurrentUser\My' `
  -KeyAlgorithm RSA `
  -KeyLength 2048 `
  -KeyExportPolicy Exportable `
  -KeyUsage DigitalSignature, KeyEncipherment, CertSign, CRLSign `
  -NotAfter (Get-Date).AddYears(1) `
  -TextExtension @(
    "2.5.29.17={text}IPAddress=$LanIp",
    '2.5.29.19={critical}{text}ca=1&pathlength=0',
    '2.5.29.37={text}1.3.6.1.5.5.7.3.1'
  )

$randomBytes = New-Object byte[] 32
$random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$random.GetBytes($randomBytes)
$random.Dispose()
$password = [Convert]::ToBase64String($randomBytes)
$securePassword = ConvertTo-SecureString $password -AsPlainText -Force
Set-Content -Path $passwordPath -Value $password -NoNewline
Export-PfxCertificate -Cert $certificate -FilePath $pfxPath -Password $securePassword -Force | Out-Null
Export-Certificate -Cert $certificate -FilePath $certPath -Force | Out-Null

[PSCustomObject]@{
  Certificate = $certPath
  PrivateKeyBundle = $pfxPath
  PasswordFile = $passwordPath
  Thumbprint = $certificate.Thumbprint
  Expires = $certificate.NotAfter
  TrustInstallation = 'Not installed automatically; import the public certificate on the test phone.'
} | Format-List
