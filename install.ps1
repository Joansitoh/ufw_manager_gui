# Installs or updates UFW Manager on Windows, only for the current user:
#   irm https://raw.githubusercontent.com/Joansitoh/ufw_manager_gui/master/install.ps1 | iex
# Everything lives in a function, so that a download cut halfway runs nothing.

function Install-UfwManager {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # The progress bar makes old PowerShell very slow.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  if (-not [Environment]::Is64BitOperatingSystem) { throw 'UFW Manager needs 64-bit Windows.' }

  Write-Host 'Looking for the latest version...'
  $release = Invoke-RestMethod 'https://api.github.com/repos/Joansitoh/ufw_manager_gui/releases/latest' -UseBasicParsing
  $version = $release.tag_name -replace '^v'
  $asset = $release.assets | Where-Object name -Like '*-setup.exe' | Select-Object -First 1
  if (-not $asset) { throw "Version $version has no Windows installer." }

  $uninstall = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
  $find = { Get-ItemProperty $uninstall -ErrorAction SilentlyContinue | Where-Object DisplayName -Like 'UFW Manager GUI*' | Select-Object -First 1 }
  if ((& $find).DisplayVersion -eq $version) {
    Write-Host "UFW Manager $version is already installed." -ForegroundColor Green
    return
  }

  $setup = Join-Path ([IO.Path]::GetTempPath()) "ufw-manager-$([guid]::NewGuid()).exe"
  try {
    Write-Host "Downloading UFW Manager $version ($([math]::Round($asset.size / 1MB)) MB)..."
    Invoke-WebRequest $asset.browser_download_url -OutFile $setup -UseBasicParsing
    $hash = (Get-FileHash $setup -Algorithm SHA256).Hash
    if ("sha256:$hash" -ne $asset.digest) { throw 'The download does not match the published file. Nothing was installed.' }

    Write-Host 'Installing...'
    $process = Start-Process $setup '/S' -Wait -PassThru
    if ($process.ExitCode) { throw "The installer failed with code $($process.ExitCode)." }
  } finally {
    Remove-Item $setup -Force -ErrorAction SilentlyContinue
  }

  $installed = & $find
  if (-not $installed) { throw 'The installer finished, but UFW Manager is not there.' }
  Write-Host "UFW Manager $version is ready. You will find it in the Start menu." -ForegroundColor Green
  Start-Process (($installed.DisplayIcon -replace ',\d+$').Trim('"'))
}

Install-UfwManager
