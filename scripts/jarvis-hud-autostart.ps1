<#
.SYNOPSIS
    Make the JARVIS HUD start when you sign in to Windows (or undo that).

.DESCRIPTION
    Adds a shortcut to your personal Startup folder that runs jarvis-hud.ps1,
    plus "JARVIS" shortcuts on the Desktop and in the Start Menu. No administrator rights, no
    scheduled task, no registry changes. Run with -Remove to delete both.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\jarvis-hud-autostart.ps1
    powershell -ExecutionPolicy Bypass -File scripts\jarvis-hud-autostart.ps1 -ShortcutsOnly
    powershell -ExecutionPolicy Bypass -File scripts\jarvis-hud-autostart.ps1 -Remove
#>
param(
    [switch]$Remove,
    [switch]$NoDesktopShortcut,
    # Desktop and Start Menu shortcuts only; do not start at sign-in.
    [switch]$ShortcutsOnly
)

$ErrorActionPreference = 'Stop'
$launcher = Join-Path $PSScriptRoot 'jarvis-hud.ps1'
$startupLink = Join-Path ([Environment]::GetFolderPath('Startup')) 'JARVIS HUD.lnk'
$desktopLink = Join-Path ([Environment]::GetFolderPath('Desktop')) 'JARVIS.lnk'
# Start Menu entry: press the Windows key and type JARVIS.
$menuLink = Join-Path ([Environment]::GetFolderPath('Programs')) 'JARVIS.lnk'

if ($Remove) {
    foreach ($link in @($startupLink, $desktopLink, $menuLink)) {
        if (Test-Path $link) {
            Remove-Item $link -Confirm:$false
            Write-Host "Removed $link"
        }
    }
    Write-Host 'JARVIS will no longer start at sign-in.'
    exit 0
}

if (-not (Test-Path $launcher)) { throw "Launcher not found: $launcher" }

$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$launcher`""
$shell = New-Object -ComObject WScript.Shell

function New-JarvisShortcut([string]$Path) {
    $shortcut = $shell.CreateShortcut($Path)
    $shortcut.TargetPath = $powershell
    $shortcut.Arguments = $arguments
    $shortcut.WorkingDirectory = Split-Path -Parent $PSScriptRoot
    $shortcut.WindowStyle = 7  # minimised: no console flash
    $shortcut.Description = 'Start the JARVIS HUD'
    $shortcut.Save()
    Write-Host "Created $Path"
}

if ($ShortcutsOnly) {
    if (Test-Path $startupLink) { Remove-Item $startupLink -Confirm:$false }
} else {
    New-JarvisShortcut $startupLink
}
New-JarvisShortcut $menuLink
if (-not $NoDesktopShortcut) { New-JarvisShortcut $desktopLink }
if ($ShortcutsOnly) {
    Write-Host 'Shortcuts created. JARVIS will not start at sign-in.'
} else {
    Write-Host 'JARVIS will start automatically the next time you sign in.'
}
