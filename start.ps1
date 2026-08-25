# Exam System Startup Script
# Auto-kill old process on port 3001, then start server

$ErrorActionPreference = "Continue"

Write-Host "Checking port 3001..." -ForegroundColor Cyan
$connections = Get-NetTCPConnection -LocalPort 3001 -ErrorAction SilentlyContinue
if ($connections) {
    foreach ($conn in $connections) {
        $procId = $conn.OwningProcess
        $procName = (Get-Process -Id $procId -ErrorAction SilentlyContinue).ProcessName
        Write-Host "  Found process: $procName (PID: $procId), stopping..." -ForegroundColor Yellow
        Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Seconds 1.5
    Write-Host "  Old process stopped" -ForegroundColor Green
} else {
    Write-Host "  Port 3001 is free" -ForegroundColor Green
}

# ----- Lark CLI self-check (locate actual lark-cli path if configured one is stale) -----
Write-Host ""
Write-Host "Checking lark-cli path..." -ForegroundColor Cyan
$cfgPath = Join-Path $PSScriptRoot "config.json"
$larkCli = $null
if (Test-Path $cfgPath) {
    try {
        $cfg = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $larkCli = $cfg.larkCliPath
    } catch {
        Write-Host "  [WARN] config.json could not be parsed: $_" -ForegroundColor Yellow
    }
}
if ($larkCli -and -not (Test-Path $larkCli)) {
    Write-Host "  Configured lark-cli not found: $larkCli" -ForegroundColor Yellow
    # Probe for the actual installed version under the lark plugin dir
    $base = "C:\Users\$env:USERNAME\.trae-cn\plugins\trae-remote-official\lark"
    $found = Get-ChildItem $base -Directory -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending |
        ForEach-Object {
            $p = Join-Path $_.FullName "bin\lark-cli.exe"
            if (Test-Path $p) { $p }
        } | Select-Object -First 1
    if ($found) {
        Write-Host "  Found actual lark-cli: $found" -ForegroundColor Green
        Write-Host "  Auto-fixing config.json larkCliPath..." -ForegroundColor Green
        try {
            $cfg.larkCliPath = $found
            $jStr = $cfg | ConvertTo-Json -Depth 5 -Compress
            [System.IO.File]::WriteAllText($cfgPath, $jStr, [System.Text.UTF8Encoding]::new($false))
            Write-Host "  config.json updated successfully." -ForegroundColor Green
        } catch {
            Write-Host "  [WARN] Failed to update config.json: $_" -ForegroundColor Yellow
        }
    } else {
        Write-Host "  [WARN] Could not locate any lark-cli under plugin dir." -ForegroundColor Yellow
    }
} else {
    Write-Host "  lark-cli path OK: $larkCli" -ForegroundColor Green
}

Write-Host ""
Write-Host "Starting exam system..." -ForegroundColor Cyan
Write-Host ""

Set-Location $PSScriptRoot
& "$env:ProgramFiles\nodejs\node.exe" relay-server.js
$exitCode = $LASTEXITCODE

# Exit code 42 = token expired, wait 3s then auto-restart the server
while ($exitCode -eq 42) {
    Write-Host ""
    Write-Host "[Token] token expired, server exited. Auto-restarting in 3s..." -ForegroundColor Yellow
    Start-Sleep -Seconds 3
    & "$env:ProgramFiles\nodejs\node.exe" relay-server.js
    $exitCode = $LASTEXITCODE
}

Write-Host ""
Write-Host "Server stopped (not restarting)." -ForegroundColor Magenta