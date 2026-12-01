# Сборка vova-print-agent.exe: печатный агент без установленного на ПК Python.
# Запуск из папки print_agent (на машине сборки нужен Python 3.11–3.14):
#   powershell -ExecutionPolicy Bypass -File .\build-exe.ps1
# Результат: print_agent\vova-print-agent.exe. Сам exe в git не кладём (см. .gitignore).

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ScriptDir

$BuildVenv = Join-Path $ScriptDir ".build-venv"
$BuildPython = Join-Path $BuildVenv "Scripts\python.exe"
$WorkDir = Join-Path $ScriptDir "build"

if (Test-Path $BuildVenv) {
    Remove-Item $BuildVenv -Recurse -Force
}
& py -3 -m venv $BuildVenv
if ($LASTEXITCODE -ne 0) { throw "Не удалось создать окружение сборки." }

& $BuildPython -m pip install -q -r (Join-Path $ScriptDir "requirements.txt") pyinstaller
if ($LASTEXITCODE -ne 0) { throw "Не удалось установить pywin32 или PyInstaller." }

& $BuildPython -m PyInstaller --noconfirm --clean --onefile --console `
    --name vova-print-agent `
    --distpath $ScriptDir `
    --workpath $WorkDir `
    --specpath $WorkDir `
    (Join-Path $ScriptDir "main.py")
if ($LASTEXITCODE -ne 0) { throw "PyInstaller завершился с ошибкой." }

Remove-Item $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $BuildVenv -Recurse -Force -ErrorAction SilentlyContinue
Write-Host "Готово: $(Join-Path $ScriptDir 'vova-print-agent.exe')"
