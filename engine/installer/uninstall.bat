@echo off & chcp 65001 >nul & goto :messages
rem Jump after changing code page so cmd reads the Korean text correctly with LF endings.
:messages
set "SuccessMessage=[GhostPiP] 엔진 등록이 해제되었습니다."
setlocal DisableDelayedExpansion
set "UninstallScript=%~dp0uninstall.ps1"
cd /d "%TEMP%" || exit /b 1
setlocal EnableDelayedExpansion
(
    powershell -NoProfile -ExecutionPolicy Bypass -File "!UninstallScript!"
    set "RC=!errorlevel!"
    echo.
    if "!RC!"=="0" (
        echo !SuccessMessage!
    ) else (
        echo [GhostPiP] Uninstall failed.
    )
    pause
    exit !RC!
)
