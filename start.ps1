# 启动 Prism Bridge 与附件预览服务（Windows）
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root

$node = if ($env:PRISM_NODE) { $env:PRISM_NODE } else { (Get-Command node -ErrorAction Stop).Source }
$tokenFile = Join-Path $root '.prism-bridge-token'
if (-not (Test-Path -LiteralPath $tokenFile) -or (Get-Item -LiteralPath $tokenFile).Length -eq 0) {
    & $node -e "console.log(require('crypto').randomBytes(16).toString('hex'))" |
        Set-Content -LiteralPath $tokenFile -Encoding ascii
}

New-Item -ItemType Directory -Force -Path (Join-Path $root 'storage\assets'), (Join-Path $root 'storage\images'), (Join-Path $root 'storage\renders'), (Join-Path $root 'storage\logs') | Out-Null
$env:PRISM_BRIDGE_URL = if ($env:PRISM_BRIDGE_URL) { $env:PRISM_BRIDGE_URL } else { 'http://127.0.0.1:52300' }

$bridgeOut = Join-Path $root 'storage\logs\bridge.out.log'
$bridgeErr = Join-Path $root 'storage\logs\bridge.err.log'
$serverOut = Join-Path $root 'storage\logs\server.out.log'
$serverErr = Join-Path $root 'storage\logs\server.err.log'

$bridge = Start-Process -FilePath $node -ArgumentList 'prism-bridge.mjs' -WorkingDirectory $root `
    -RedirectStandardOutput $bridgeOut -RedirectStandardError $bridgeErr -PassThru -NoNewWindow
$server = Start-Process -FilePath $node -ArgumentList 'server.mjs' -WorkingDirectory $root `
    -RedirectStandardOutput $serverOut -RedirectStandardError $serverErr -PassThru -NoNewWindow

Write-Host "Bridge PID=$($bridge.Id)  Server PID=$($server.Id)"
$port = if ($env:PRISM_PORT) { $env:PRISM_PORT } else { '8899' }
Write-Host "打开 http://127.0.0.1:$port/"

try {
    Wait-Process -Id $server.Id
} finally {
    foreach ($p in @($bridge, $server)) {
        if ($p -and -not $p.HasExited) {
            Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
        }
    }
}
