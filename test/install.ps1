# Runs install.ps1 for real with the installer in dist/, as if it was the latest release.
# It installs the app, so it is meant for CI. -Tampered only checks that a wrong file is refused.
param([switch]$Tampered)
$ErrorActionPreference = 'Stop'

$package = Get-Item "$PSScriptRoot/../dist/*-setup.exe" | Select-Object -First 1
$digest = if ($Tampered) { 'sha256:0' } else { "sha256:$((Get-FileHash $package).Hash)" }
$tag = 'v' + ($package.Name -replace '^ufw-manager-gui-|-setup\.exe$')

# Functions win over cmdlets, so these stand in for GitHub.
function Invoke-RestMethod {
  [pscustomobject]@{ tag_name = $tag; assets = @([pscustomobject]@{ name = $package.Name; size = $package.Length; digest = $digest; browser_download_url = 'x' }) }
}
function Invoke-WebRequest { param($Uri, $OutFile, [switch]$UseBasicParsing) Copy-Item $package $OutFile }

$install = Get-Content "$PSScriptRoot/../install.ps1" -Raw
if ($Tampered) {
  try { Invoke-Expression $install } catch { if ("$_" -like '*does not match*') { 'Refused, as it should.'; return } }
  throw "A tampered installer was not refused as expected. Error: $($Error[0])"
}
& $PSCommandPath -Tampered

Invoke-Expression $install
Start-Sleep 10
if (-not (Get-Process ufw-manager-gui -ErrorAction SilentlyContinue)) { throw 'The app did not start.' }
Get-Process ufw-manager-gui | Stop-Process -Force
if ((Invoke-Expression $install 6>&1 | Out-String) -notlike '*already installed*') { throw 'It did not notice that it is up to date.' }
