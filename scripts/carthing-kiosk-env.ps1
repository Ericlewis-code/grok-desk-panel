# Writes the quoted kiosk-env override on the Car Thing and restarts the kiosk.
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\carthing-kiosk-env.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\carthing-kiosk-env.ps1 -NoRestart
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\carthing-kiosk-env.ps1 -Device 10.42.1.234
#
# KIOSK_EXTRA must be quoted. The kiosk launcher sources this file as a shell
# script, so an unquoted second flag is executed as a command and crash-loops
# chromium-kiosk (exit 127).

param(
    [string]$Device = "10.42.1.234",
    [string]$KioskUrl = "http://localhost:8443/",
    [switch]$NoRestart
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ($env:CARTHING_HOST -and $Device -eq "10.42.1.234") {
    $Device = $env:CARTHING_HOST
}

$Extra = "--enable-features=AcceleratedVideoDecoder,allow_user_media_access --use-fake-ui-for-media-stream"
$content = "KIOSK_URL=$KioskUrl`nKIOSK_EXTRA=`"$Extra`"`n"

$tmp = Join-Path $env:TEMP "kiosk-env-quoted"
[System.IO.File]::WriteAllText($tmp, $content, (New-Object System.Text.UTF8Encoding $false))

Write-Host "Copying kiosk-env to root@${Device}:/opt/superbird-kiosk/kiosk-env"
& scp -o BatchMode=yes -o ConnectTimeout=8 $tmp "root@${Device}:/opt/superbird-kiosk/kiosk-env"
if ($LASTEXITCODE -ne 0) { throw "scp failed with exit $LASTEXITCODE" }

& ssh -o BatchMode=yes -o ConnectTimeout=8 "root@$Device" "cat /opt/superbird-kiosk/kiosk-env"
if ($LASTEXITCODE -ne 0) { throw "ssh cat failed with exit $LASTEXITCODE" }

if (-not $NoRestart) {
    Write-Host "Restarting chromium-kiosk..."
    & ssh -o BatchMode=yes -o ConnectTimeout=8 "root@$Device" "systemctl restart chromium-kiosk && systemctl is-active chromium-kiosk"
    if ($LASTEXITCODE -ne 0) { throw "kiosk restart failed with exit $LASTEXITCODE" }
}

Write-Host "Done."