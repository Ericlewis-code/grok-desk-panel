Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

$pythonExe = $null
$pythonArgs = @()
if (Get-Command py -ErrorAction SilentlyContinue) {
    $pythonExe = "py"
    $pythonArgs = @("-3")
} elseif (Get-Command python -ErrorAction SilentlyContinue) {
    $pythonExe = (Get-Command python).Source
} elseif (Get-Command python3 -ErrorAction SilentlyContinue) {
    $pythonExe = (Get-Command python3).Source
} else {
    throw "Python 3 was not found. Install it from https://www.python.org/downloads/ and retry."
}

if (-not (Test-Path -LiteralPath ".venv")) {
    Write-Host "Creating virtual environment..."
    & $pythonExe @pythonArgs -m venv .venv
}

$venvPython = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
if (-not (Test-Path -LiteralPath $venvPython)) {
    throw "The virtual environment exists but .venv\Scripts\python.exe is missing."
}

Write-Host "Installing requirements..."
& $venvPython -m pip install --upgrade pip
& $venvPython -m pip install -r requirements.txt

if (-not (Test-Path -LiteralPath ".env") -and (Test-Path -LiteralPath ".env.example")) {
    Copy-Item .env.example .env
    Write-Host "Copied .env.example to .env. Add your XAI_API_KEY there when you have one."
}

Write-Host "Starting Little Electro on http://0.0.0.0:8443"
Write-Host "Open http://127.0.0.1:8443 in a desktop browser sized to 800x480 to test."
Write-Host "HTTP is fine on a trusted LAN. For microphone access from another device, use HTTPS (mkcert is a good option)."
& $venvPython -m uvicorn server:app --host 0.0.0.0 --port 8443
