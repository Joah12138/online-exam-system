# 考试系统 - 新电脑一键配置脚本
# 检测当前电脑的 Lark 插件路径，更新 config.json，安装依赖

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  客服培训考试系统 - 环境配置助手" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# 确认当前目录
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $scriptDir
Write-Host "[1/4] 当前目录: $scriptDir" -ForegroundColor Green

# 检测 Lark 插件路径
Write-Host "[2/4] 正在检测 Lark 插件路径..." -ForegroundColor Green

$possiblePaths = @(
    # TRAE Plugin 标准路径
    "$env:USERPROFILE\.trae-cn\plugins\trae-remote-official\lark\1.0.3\bin\lark-cli.exe",
    "$env:USERPROFILE\.trae-cn\plugins\trae-remote-official\lark\1.0.2\bin\lark-cli.exe",
    "$env:USERPROFILE\.trae-cn\plugins\trae-remote-official\lark\1.0.1\bin\lark-cli.exe",
    # 也可能在 %LOCALAPPDATA%
    "$env:LOCALAPPDATA\Programs\Trae\resources\plugins\lark\bin\lark-cli.exe",
    # 全局 PATH 中的 lark-cli
    "lark-cli.exe"
)

$foundLarkCli = $null
foreach ($p in $possiblePaths) {
    if (Test-Path $p) {
        $foundLarkCli = $p
        break
    }
}

if (-not $foundLarkCli) {
    Write-Host "  ! 未找到 Lark 插件，尝试查找..." -ForegroundColor Yellow
    # 尝试在 TRAE 安装目录中搜索
    $searchPaths = @(
        "$env:LOCALAPPDATA\Programs\Trae",
        "$env:USERPROFILE\.trae-cn\plugins"
    )
    foreach ($sp in $searchPaths) {
        if (Test-Path $sp) {
            $found = Get-ChildItem -Path $sp -Recurse -Filter "lark-cli.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($found) {
                $foundLarkCli = $found.FullName
                break
            }
        }
    }
}

if ($foundLarkCli) {
    Write-Host "  找到 Lark 插件: $foundLarkCli" -ForegroundColor Green
} else {
    Write-Host "  ! 未找到 Lark 插件。" -ForegroundColor Yellow
    Write-Host "  请先安装 Trae Work 并在其中安装 Lark 插件。" -ForegroundColor Yellow
    Write-Host "  安装完成后，重新运行此脚本。" -ForegroundColor Yellow
    $foundLarkCli = "请手动填写 lark-cli.exe 的完整路径"
}

# 更新 config.json
Write-Host "[3/4] 正在更新 config.json..." -ForegroundColor Green

$configPath = Join-Path $scriptDir "config.json"
if (Test-Path $configPath) {
    $config = Get-Content $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
    
    # 转义路径中的反斜杠（JSON 格式需要）
    $escapedPath = $foundLarkCli -replace '\\', '\\'
    $config.larkCliPath = $escapedPath
    
    $config | ConvertTo-Json -Depth 10 | Set-Content $configPath -Encoding UTF8
    Write-Host "  config.json 已更新" -ForegroundColor Green
    Write-Host "  larkCliPath: $foundLarkCli" -ForegroundColor Gray
} else {
    Write-Host "  ! 未找到 config.json，请确认 exam-system 目录完整" -ForegroundColor Red
    exit 1
}

# 安装依赖
Write-Host "[4/4] 正在安装 Node.js 依赖（npm install）..." -ForegroundColor Green
try {
    npm install
    Write-Host "  依赖安装完成" -ForegroundColor Green
} catch {
    Write-Host "  ! 依赖安装失败: $_" -ForegroundColor Red
    Write-Host "  请确认 Node.js 已安装并添加到 PATH" -ForegroundColor Yellow
    Write-Host "  安装完成后，手动运行: npm install" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  配置完成！" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "下一步：在 Trae Work 中打开此文件夹，然后告诉 AI：" -ForegroundColor White
Write-Host "  '帮我授权 lark-cli，连接到飞书多维表格'" -ForegroundColor Yellow
Write-Host ""
Write-Host "授权完成后，就可以启动系统了：" -ForegroundColor White
Write-Host "  .\start.ps1" -ForegroundColor Yellow
Write-Host ""
Write-Host "详细说明请阅读: 考试系统·项目文档.html" -ForegroundColor Gray
Write-Host ""