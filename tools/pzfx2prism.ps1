param(
    [Parameter(Mandatory = $true)][string]$InputFile,
    [Parameter(Mandatory = $true)][string]$OutputFile,
    [string]$PrismExe = ''
)

$ErrorActionPreference = 'Stop'

$InputFile = (Resolve-Path -LiteralPath $InputFile).Path
$OutputFile = [System.IO.Path]::GetFullPath($OutputFile)
$outDir = Split-Path -Parent $OutputFile
if ($outDir) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }

function Find-PrismExe {
    param([string]$Explicit)
    if ($Explicit -and (Test-Path -LiteralPath $Explicit)) { return (Resolve-Path -LiteralPath $Explicit).Path }

    $candidates = @(
        $env:PRISM_EXE,
        'C:\Program Files\GraphPad\Prism\prism.exe',
        'C:\Program Files\GraphPad\Prism 11\prism.exe',
        'C:\Program Files\GraphPad\Prism 10\prism.exe',
        'C:\Program Files\GraphPad\Prism 12\prism.exe',
        'C:\Program Files (x86)\GraphPad\Prism 11\prism.exe',
        'C:\Program Files (x86)\GraphPad\Prism 10\prism.exe'
    )
    foreach ($p in $candidates) {
        if ($p -and (Test-Path -LiteralPath $p)) { return (Resolve-Path -LiteralPath $p).Path }
    }
    throw 'Prism 10/11 is required for .pzfx to .prism conversion. Viewer mode and Prism 7/8/9 cannot write .prism.'
}

$exe = Find-PrismExe -Explicit $PrismExe
if (Test-Path -LiteralPath $OutputFile) { Remove-Item -LiteralPath $OutputFile -Force }

$scriptPath = Join-Path $env:TEMP ('pzfx2prism-' + [Guid]::NewGuid().ToString('N') + '.pzc')
$inEsc = $InputFile.Replace('"', '""')
$outEsc = $OutputFile.Replace('"', '""')
$lines = @(
    ('Open "' + $inEsc + '"'),
    ('Save "' + $outEsc + '"'),
    'Quit'
)
$lines | Set-Content -LiteralPath $scriptPath -Encoding UTF8

try {
    $arg = "/U /C @`"$scriptPath`""
    $proc = Start-Process -FilePath $exe -ArgumentList $arg -WindowStyle Hidden -PassThru

    $deadline = (Get-Date).AddSeconds(240)
    while ((Get-Date) -lt $deadline) {
        if (Test-Path -LiteralPath $OutputFile) {
            $len = (Get-Item -LiteralPath $OutputFile).Length
            if ($len -gt 0) { break }
        }
        if ($proc.HasExited -and -not (Test-Path -LiteralPath $OutputFile)) {
            Start-Sleep -Milliseconds 700
            if (-not (Test-Path -LiteralPath $OutputFile)) { break }
        }
        Start-Sleep -Milliseconds 500
    }

    if (-not (Test-Path -LiteralPath $OutputFile) -or (Get-Item -LiteralPath $OutputFile).Length -eq 0) {
        try { if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force } } catch { }
        throw "Prism could not save .pzfx as .prism: $exe"
    }

    # Prism zip (.prism) starts with PK. If Prism kept the legacy format, the
    # output is XML and the downstream zip reader must not receive it.
    $sig = [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($OutputFile), 0, 2)
    if ($sig -ne 'PK') {
        throw "Prism saved a non-.prism file: $OutputFile"
    }

    Write-Output "converted=$OutputFile"
} finally {
    Remove-Item -LiteralPath $scriptPath -Force -ErrorAction SilentlyContinue
}

