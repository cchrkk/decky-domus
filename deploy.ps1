param(
    [string]$HostName = "deck@steamdeck.local",
    [string]$PluginName = "domus",
    [string]$OldPluginName = "",
    [switch]$NoRestart
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$archive = Join-Path $env:TEMP "domus-plugin.tgz"

Push-Location $root
try {
    npm install
    npm run build

    if (Test-Path $archive) { Remove-Item $archive -Force }
    tar -czf $archive --exclude=node_modules --exclude=.git --exclude=__pycache__ --exclude=*.pyc --exclude=*.map -C $root .
    if ($LASTEXITCODE -ne 0) { throw "tar failed" }

    scp $archive "${HostName}:/tmp/domus-plugin.tgz"
    if ($LASTEXITCODE -ne 0) { throw "scp failed" }

    $remote = @"
set -e
sudo rm -rf /home/deck/homebrew/plugins/$PluginName
sudo mkdir -p /home/deck/homebrew/plugins/$PluginName
sudo tar -xzf /tmp/domus-plugin.tgz -C /home/deck/homebrew/plugins/$PluginName
rm -f /tmp/domus-plugin.tgz
"@
    if ($OldPluginName) {
        $remote = "sudo rm -rf /home/deck/homebrew/plugins/$OldPluginName`n" + $remote
    }
    ssh $HostName $remote
    if ($LASTEXITCODE -ne 0) { throw "remote install failed" }

    if (-not $NoRestart) {
        ssh $HostName "sudo systemctl restart plugin_loader"
        if ($LASTEXITCODE -ne 0) { throw "plugin_loader restart failed" }
    }

    Write-Host "Domus installed in ~/homebrew/plugins/$PluginName"
}
finally {
    Pop-Location
}
