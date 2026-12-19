@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"
echo.
if not "%EXIT_CODE%"=="0" (
    echo [GhostPiP] 엔진 등록에 실패했습니다. 위 오류 메시지를 확인해 주세요.
    pause
    exit /b %EXIT_CODE%
)
echo [GhostPiP] 엔진 등록이 완료되었습니다.
pause
exit /b 0
