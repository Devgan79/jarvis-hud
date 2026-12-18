<#
.SYNOPSIS
    Start the JARVIS HUD: Ollama, the OpenJarvis server, then the HUD window.

.DESCRIPTION
    Safe to run repeatedly. Anything already running is reused. The HUD opens in
    its own Edge (or Chrome) app window with a dedicated browser profile, so the
    microphone permission you grant once is remembered and audio may play
    without a click.

    Windows PowerShell 5.1 compatible.

.PARAMETER Port
    Port of the OpenJarvis API server. Default 8000.

.PARAMETER NoWindow
    Start the services but do not open the HUD window.
#>
param(
    [int]$Port = 8000,
    [switch]$NoWindow
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$BaseUrl = "http://127.0.0.1:$Port"
$LogDir = Join-Path $env:LOCALAPPDATA 'JarvisHUD'
New-Item -ItemType Directory -Force $LogDir | Out-Null
$LogFile = Join-Path $LogDir 'launcher.log'

function Write-Log([string]$Message) {
    $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    Add-Content -Path $LogFile -Value $line -Encoding utf8
    Write-Host $line
}

function Test-Url([string]$Url) {
    try {
        $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 3
        return $response.StatusCode -eq 200
    } catch {
        return $false
    }
}

function Wait-Url([string]$Url, [int]$Seconds) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        if (Test-Url $Url) { return $true }
        Start-Sleep -Seconds 2
    }
    return $false
}

Write-Log "Starting JARVIS HUD from $RepoRoot"

# 1. Ollama (the local language model runtime)
if (-not (Test-Url 'http://127.0.0.1:11434/api/version')) {
    $ollama = Get-Command ollama -ErrorAction SilentlyContinue
    if ($ollama) {
        Write-Log 'Starting Ollama'
        Start-Process -FilePath $ollama.Source -ArgumentList 'serve' -WindowStyle Hidden
        if (-not (Wait-Url 'http://127.0.0.1:11434/api/version' 30)) {
            Write-Log 'WARNING: Ollama did not come up; Jarvis will have no language model.'
        }
    } else {
        Write-Log 'WARNING: Ollama is not installed or not on PATH.'
    }
}

# 2. HUD web bundle (built once; rebuild with "npm run build" in frontend/)
$StaticIndex = Join-Path $RepoRoot 'src\openjarvis\server\static\index.html'
$builtNow = $false
if (-not (Test-Path $StaticIndex)) {
    $npm = Get-Command npm -ErrorAction SilentlyContinue
    if (-not $npm) { throw 'The HUD is not built and npm was not found. Run "npm run build" in the frontend folder.' }
    Write-Log 'Building the HUD (first run only)'
    Push-Location (Join-Path $RepoRoot 'frontend')
    try {
        if (-not (Test-Path 'node_modules')) { & $npm.Source install | Out-Null }
        & $npm.Source run build | Out-Null
    } finally {
        Pop-Location
    }
    $builtNow = $true
}

# 3. OpenJarvis API server
$jarvisExe = Join-Path $RepoRoot '.venv\Scripts\jarvis.exe'
$uv = Get-Command uv -ErrorAction SilentlyContinue

function Start-JarvisServer {
    Push-Location $RepoRoot
    try {
        if ($uv) {
            & $uv.Source run --extra desktop jarvis start --port $Port | Out-Null
        } elseif (Test-Path $jarvisExe) {
            & $jarvisExe start --port $Port | Out-Null
        } else {
            throw 'Neither uv nor .venv\Scripts\jarvis.exe was found.'
        }
    } finally {
        Pop-Location
    }
}

if ((Test-Url "$BaseUrl/health") -and $builtNow -and (Test-Path $jarvisExe)) {
    # A server that started before the bundle existed does not serve it.
    Write-Log 'Restarting the server to pick up the new HUD build'
    & $jarvisExe stop | Out-Null
    Start-Sleep -Seconds 2
}

if (-not (Test-Url "$BaseUrl/health")) {
    Write-Log 'Starting the OpenJarvis server'
    Start-JarvisServer
    if (-not (Wait-Url "$BaseUrl/health" 120)) {
        Write-Log "ERROR: the server did not answer on $BaseUrl. See $env:USERPROFILE\.openjarvis\server.log"
        exit 1
    }
}
Write-Log 'Server is up'

if ($NoWindow) { exit 0 }

# 4. HUD window
$browser = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

if (-not $browser) {
    Write-Log 'No Edge or Chrome found; opening the HUD in the default browser.'
    Start-Process "$BaseUrl/hud"
    exit 0
}

$profileDir = Join-Path $LogDir 'BrowserProfile'
$browserArgs = @(
    "--app=$BaseUrl/hud",
    "--user-data-dir=`"$profileDir`"",
    '--no-first-run',
    '--no-default-browser-check',
    '--start-maximized',
    # Let Jarvis speak without a click, and keep listening when the window
    # is minimised or covered.
    '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows'
)
Write-Log "Opening the HUD in $(Split-Path -Leaf $browser)"
Start-Process -FilePath $browser -ArgumentList $browserArgs
