# Starts the Little Electro desk-panel server and the SSH reverse tunnel when they
# are not already running. Does not stop or replace an existing listener.
#
# Usage (from any directory):
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-panel.ps1
#
# The tunnel must use 127.0.0.1, not localhost (Windows localhost can be IPv6,
# and the server only listens on IPv4). Avast blocks inbound TCP 8443, so the
# Car Thing reaches the panel only through this tunnel.

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root

$Device = if ($env:CARTHING_HOST) { $env:CARTHING_HOST } else { "10.42.1.234" }
$Port = 8443
$VenvPython = Join-Path $Root ".venv\Scripts\python.exe"

function Test-PortListening([int]$ListenPort) {
    return [bool](Get-NetTCPConnection -LocalPort $ListenPort -State Listen -ErrorAction SilentlyContinue)
}

function Test-TunnelRunning {
    $procs = Get-CimInstance Win32_Process -Filter "Name='ssh.exe'" -ErrorAction SilentlyContinue
    foreach ($p in $procs) {
        if ($p.CommandLine -and $p.CommandLine -match "8443:127\.0\.0\.1:8443" -and $p.CommandLine -match [regex]::Escape($Device)) {
            return $true
        }
    }
    return $false
}

if (-not (Test-Path -LiteralPath $VenvPython)) {
    Write-Host "Virtual environment not found. Run .\run_server.ps1 once to create it, then rerun this script."
    exit 1
}

if (Test-PortListening $Port) {
    Write-Host "Panel server already listening on port $Port. Leaving it alone."
} else {
    Write-Host "Starting panel server on 0.0.0.0:$Port ..."
    $server = Start-Process -FilePath $VenvPython -ArgumentList @("-m", "uvicorn", "server:app", "--host", "0.0.0.0", "--port", "$Port") -WorkingDirectory $Root -WindowStyle Normal -PassThru
    Write-Host "Server PID $($server.Id). Leave that window open."
    $ok = $false
    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Seconds 1
        if (Test-PortListening $Port) { $ok = $true; break }
    }
    if (-not $ok) {
        Write-Host "Server did not start listening on $Port. Check the server window."
        exit 1
    }
}

if (Test-TunnelRunning) {
    Write-Host "SSH reverse tunnel already running. Leaving it alone."
} else {
    Write-Host "Starting SSH reverse tunnel to ${Device} (8443:127.0.0.1:8443) ..."
    $sshArgs = @(
        "-N",
        "-o", "ServerAliveInterval=30",
        "-o", "ExitOnForwardFailure=yes",
        "-R", "8443:127.0.0.1:8443",
        "root@$Device"
    )
    $tun = Start-Process -FilePath "ssh" -ArgumentList $sshArgs -WindowStyle Normal -PassThru
    Write-Host "Tunnel PID $($tun.Id). Leave that window open. If SSH asks to trust the host, type yes. The root password is empty."
}

# The Car Thing has no RTC or NTP over USB, so set its clock from this PC.
# (The panel also corrects itself from the server's Date header.)
$epoch = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
& ssh -o BatchMode=yes -o ConnectTimeout=8 "root@$Device" "date -u -s @$epoch >/dev/null && timedatectl set-timezone America/Los_Angeles && date" 2>&1 | ForEach-Object { Write-Host "Car Thing clock: $_" }
Write-Host "Done. The Car Thing kiosk should load http://localhost:8443/ through the tunnel."