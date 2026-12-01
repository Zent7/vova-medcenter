param(
    [string]$Server = "https://vova-medcenter.ravil.space",
    [string]$Token = ""
)

# Установка печатного агента на ПК клиники.
# Запускать из папки print_agent:
#   powershell -ExecutionPolicy Bypass -File .\install-print-agent.ps1
# Если рядом лежит vova-print-agent.exe, Python не нужен: агент запускается из exe.
# Иначе ставится Python-версия: проверяется Python 3.11–3.14 и создаётся .venv с pywin32.
# Проверяет Word и Excel, пишет agent.json и проверяет связь с сервером.
# Токен на экран не выводится.

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ScriptDir

foreach ($progId in @("Word.Application", "Excel.Application")) {
    if (-not (Test-Path "Registry::HKEY_CLASSES_ROOT\$progId")) {
        Write-Host "Не найден $progId. На этом ПК должны быть установлены Microsoft Word и Excel." -ForegroundColor Red
        exit 1
    }
}

$ExePath = Join-Path $ScriptDir "vova-print-agent.exe"
$UseExe = Test-Path $ExePath

if ($UseExe) {
    Write-Host "Найден vova-print-agent.exe: Python на этом ПК не нужен."
} else {
    $pyVersion = ""
    try {
        $pyVersion = [string](& py -3 -c "import sys; print('%d.%d' % sys.version_info[:2])")
    } catch {
        $pyVersion = ""
    }
    $pyOk = $false
    if ($pyVersion -match '^3\.(\d+)$') {
        $minor = [int]$Matches[1]
        $pyOk = ($minor -ge 11 -and $minor -le 14)
    }
    if (-not $pyOk) {
        Write-Host "Нужен Python 3.11–3.14 с py launcher (python.org, при установке отметьте «py launcher»). Найдено: '$pyVersion'." -ForegroundColor Red
        exit 1
    }

    $Venv = Join-Path $ScriptDir ".venv"
    $Python = Join-Path $Venv "Scripts\python.exe"
    if (Test-Path $Venv) {
        Remove-Item $Venv -Recurse -Force
    }
    Write-Host "Создаю окружение и ставлю pywin32 (может занять несколько минут)..."
    & py -3 -m venv $Venv
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Не удалось создать окружение Python." -ForegroundColor Red
        exit 1
    }
    & $Python -m pip install -q -r (Join-Path $ScriptDir "requirements.txt")
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Не удалось установить зависимости (pywin32). Сохраните текст ошибки выше и передайте разработчику." -ForegroundColor Red
        exit 1
    }
}

$ConfigPath = Join-Path $ScriptDir "agent.json"
$created = $false
if (-not (Test-Path $ConfigPath)) {
    if (-not $Token.Trim()) {
        $Token = Read-Host "Вставьте токен агента (его выдаёт администратор сервера)"
    }
    $config = [ordered]@{ server = $Server.TrimEnd("/"); token = $Token.Trim() }
    $json = $config | ConvertTo-Json
    [System.IO.File]::WriteAllText($ConfigPath, $json, (New-Object System.Text.UTF8Encoding($false)))
    $created = $true
    Write-Host "Создан agent.json, адрес сервера: $($config.server)"
} else {
    Write-Host "agent.json уже есть, используем его."
}

if ($UseExe) {
    & $ExePath --check
} else {
    & $Python (Join-Path $ScriptDir "main.py") --check
}
if ($LASTEXITCODE -ne 0) {
    if ($created) {
        Remove-Item $ConfigPath -Force
        Write-Host "Связи с сервером нет, agent.json удалён. Запустите скрипт снова и введите адрес и токен." -ForegroundColor Red
    } else {
        Write-Host "Связи с сервером нет. Проверьте адрес и токен в agent.json и интернет на этом ПК." -ForegroundColor Red
    }
    exit 1
}

Write-Host ""
Write-Host "Готово: агент установлен, связь с сервером есть." -ForegroundColor Green
if ($UseExe) {
    Write-Host "Запуск агента: .\vova-print-agent.exe (окно не закрывать). Потом тестовая печать из программы."
} else {
    Write-Host "Запуск агента: .\start-print-agent.ps1 (окно не закрывать). Потом тестовая печать из программы."
}
Write-Host "Автозапуск при входе в Windows: .\install-print-agent-task.ps1"
