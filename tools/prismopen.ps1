param(
    [Parameter(Mandatory = $true)][string]$PrismFile
)

# Open a cached .prism in the user's Prism.
# - Prism already running: use the file association, so the document opens in
#   the existing instance instead of spawning a second Prism.
# - Prism not running: use Prism.Command automation. Directly spawning
#   prism.exe <file> is unreliable on Prism 11 because the Welcome / license
#   dialogs can swallow the file argument.
$ErrorActionPreference = 'Stop'
$PrismFile = (Resolve-Path -LiteralPath $PrismFile).Path
$base = [System.IO.Path]::GetFileNameWithoutExtension($PrismFile)

function GetDocProcess {
    Get-Process prism -ErrorAction SilentlyContinue |
        Where-Object {
            $_.MainWindowTitle -ne '' -and $_.MainWindowTitle.Contains($base)
        }
}

$existingDoc = GetDocProcess
if ($existingDoc) {
    Write-Output "already-open pid=$($existingDoc[0].Id)"
    exit 0
}

$prism = $null
$running = @(Get-Process prism -ErrorAction SilentlyContinue)
if ($running.Count -gt 0) {
    Start-Process -FilePath $PrismFile
} else {
    $prism = New-Object -ComObject Prism.Command
    $prism.Visible()
    $prism.Open($PrismFile)
    Start-Sleep -Seconds 2
    $prism.Visible()
}

$deadline = (Get-Date).AddSeconds(180)
$w = $null
while ((Get-Date) -lt $deadline) {
    $w = GetDocProcess
    if ($w) { break }
    Start-Sleep -Milliseconds 500
}

if (-not $w) {
    if ($prism) { try { $prism.Quit() } catch { } }
    Write-Error "Prism did not open document: $PrismFile"
    exit 1
}

if (-not $prism) {
    Write-Output "opened pid=$($w[0].Id)"
    exit 0
}

# Keep the COM object alive until the user closes this document window.
while ($true) {
    $alive = GetDocProcess
    if (-not $alive) { break }
    Start-Sleep -Seconds 2
}
try { $prism.Quit() } catch { }
