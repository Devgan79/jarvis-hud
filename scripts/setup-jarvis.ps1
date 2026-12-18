<#
.SYNOPSIS
    One-step setup for the JARVIS HUD on Windows.

.DESCRIPTION
    Run this once after downloading the project, and again after updating it.
    It is safe to run as often as you like.

      1. Checks for uv (Python) and Node.js, and offers to install them.
      2. Installs the Python and web dependencies.
      3. Builds the HUD.
      4. Creates your private brain-keys file and opens it so you can paste a
         free key (Groq, OpenRouter or Gemini).
      5. Creates Desktop and Start Menu shortcuts, and asks whether JARVIS
         should start when you sign in.
      6. Starts JARVIS.

    Nothing personal is stored in the project folder. Keys, memory, email
    settings and music live in %USERPROFILE%\.openjarvis.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\setup-jarvis.ps1
#>
param(
    # Skip the questions: keep existing keys, no sign-in start.
    [switch]$Quiet,
    # Prepare everything but do not launch JARVIS at the end.
    [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$ConfigDir = Join-Path $env:USERPROFILE '.openjarvis'

function Step([string]$Text) { Write-Host ''; Write-Host "==> $Text" -ForegroundColor Cyan }
function Ok([string]$Text) { Write-Host "    $Text" -ForegroundColor Green }
function Note([string]$Text) { Write-Host "    $Text" -ForegroundColor Yellow }

function Ask([string]$Question, [bool]$Default = $true) {
    if ($Quiet) { return $Default }
    $hint = if ($Default) { '[Y/n]' } else { '[y/N]' }
    $answer = Read-Host "    $Question $hint"
    if ([string]::IsNullOrWhiteSpace($answer)) { return $Default }
    return $answer.Trim().ToLower().StartsWith('y')
}

function Refresh-Path {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = "$machine;$user;$env:USERPROFILE\.local\bin;$env:USERPROFILE\.cargo\bin"
}

function Invoke-Checked([string]$What, [scriptblock]$Command) {
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "$What failed (exit code $LASTEXITCODE)." }
}

Write-Host 'JARVIS HUD setup' -ForegroundColor Cyan
Write-Host "Project: $RepoRoot"

# ---- 1. Tools ---------------------------------------------------------------
Step 'Checking tools'
Refresh-Path

if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    Note 'uv (the Python package manager this project uses) is not installed.'
    if (-not (Ask 'Install uv now from astral.sh?')) { throw 'uv is required. See https://docs.astral.sh/uv/' }
    powershell -NoProfile -ExecutionPolicy Bypass -Command 'irm https://astral.sh/uv/install.ps1 | iex'
    Refresh-Path
    if (-not (Get-Command uv -ErrorAction SilentlyContinue)) { throw 'uv was installed but is not on PATH. Open a new terminal and run setup again.' }
}
Ok ("uv " + ((uv --version) -replace '^uv ', ''))

$node = Get-Command node -ErrorAction SilentlyContinue
$nodeMajor = 0
if ($node) { $nodeMajor = [int]((node --version).TrimStart('v').Split('.')[0]) }
if ($nodeMajor -lt 22) {
    Note 'Node.js 22 or newer is needed to build the HUD.'
    if ((Get-Command winget -ErrorAction SilentlyContinue) -and (Ask 'Install Node.js LTS with winget?')) {
        winget install --id OpenJS.NodeJS.LTS --exact --silent --accept-package-agreements --accept-source-agreements
        Refresh-Path
    } else {
        throw 'Install Node.js 22+ from https://nodejs.org and run setup again.'
    }
}
Ok ("Node " + (node --version))

if (Get-Command ollama -ErrorAction SilentlyContinue) {
    Ok 'Ollama found (optional: lets JARVIS run without any cloud key)'
} else {
    Note 'Ollama not found. That is fine if you add a cloud key below.'
}

# ---- 2. Dependencies ------------------------------------------------------------
Step 'Installing Python dependencies (first run takes a few minutes)'
Push-Location $RepoRoot
try {
    Invoke-Checked 'uv sync' { uv sync --extra desktop }
} finally { Pop-Location }
Ok 'Python dependencies ready'

Step 'Installing web dependencies'
Push-Location (Join-Path $RepoRoot 'frontend')
try {
    Invoke-Checked 'npm ci' { npm ci --no-audit --no-fund --loglevel=error }

    # ---- 3. Build -----------------------------------------------------------------
    Step 'Building the HUD'
    Invoke-Checked 'npm run build' { npm run build --silent }
} finally { Pop-Location }
Ok 'HUD built'

# ---- 4. Brain keys -------------------------------------------------------------
Step 'Brain keys'
New-Item -ItemType Directory -Force $ConfigDir | Out-Null
$keysFile = Join-Path $ConfigDir 'cloud-keys.env'
if (-not (Test-Path $keysFile)) {
    Copy-Item (Join-Path $RepoRoot 'configs\cloud-keys.env.example') $keysFile
    Ok "Created $keysFile"
}
$hasKey = Select-String -Path $keysFile -Pattern '^(GROQ|OPENROUTER|GEMINI|DEEPSEEK|OPENAI)_API_KEY=\S+' -Quiet
if ($hasKey) {
    Ok 'At least one brain key is set'
} else {
    Note 'No brain key yet. JARVIS needs one free key (or Ollama) to think.'
    Note 'Easiest: Groq, free, no card: https://console.groq.com/keys'
    if (Ask 'Open the keys file in Notepad now?') {
        Start-Process notepad.exe $keysFile -Wait
        if (Select-String -Path $keysFile -Pattern '^(GROQ|OPENROUTER|GEMINI|DEEPSEEK|OPENAI)_API_KEY=\S+' -Quiet) {
            Ok 'Key saved'
        } else {
            Note 'Still no key. You can add one later: JARVIS settings > Brain > Open my brain keys file.'
        }
    }
}

# ---- 5. Shortcuts ----------------------------------------------------------------
Step 'Shortcuts'
$autostart = Join-Path $PSScriptRoot 'jarvis-hud-autostart.ps1'
if (Ask 'Start JARVIS automatically when you sign in to Windows?' $false) {
    powershell -NoProfile -ExecutionPolicy Bypass -File $autostart
} else {
    powershell -NoProfile -ExecutionPolicy Bypass -File $autostart -ShortcutsOnly
}

# ---- 6. Launch ---------------------------------------------------------------------
if ($NoLaunch) {
    Write-Host ''
    Ok 'Setup complete. Start JARVIS from the Desktop or Start Menu shortcut.'
    exit 0
}

Step 'Starting JARVIS'
# A server that was already running would keep serving the old build.
$jarvisExe = Join-Path $RepoRoot '.venv\Scripts\jarvis.exe'
if (Test-Path $jarvisExe) { & $jarvisExe stop *> $null }
Start-Process powershell.exe -WindowStyle Hidden -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'jarvis-hud.ps1')
)
Ok 'JARVIS is starting. Allow the microphone when the window asks.'
Write-Host ''
Write-Host 'Say "Hey Jarvis" or clap twice. Settings are behind the gear icon.' -ForegroundColor Cyan
