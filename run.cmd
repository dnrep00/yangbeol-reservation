@echo off
chcp 65001 >nul
setlocal
title 양벌 예약 도우미 - 대시보드 (이 창을 닫으면 예약이 멈춥니다)
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js가 없습니다. 먼저 setup.cmd 를 실행하세요.
  goto :fail
)
if not exist "node_modules\playwright" (
  echo 부품이 설치되어 있지 않습니다. 먼저 setup.cmd 를 실행하세요.
  goto :fail
)
if not exist "config\account.json" (
  echo 계정 파일 config\account.json 이 없습니다. 먼저 setup.cmd 를 실행하세요.
  goto :fail
)

echo.
echo   대시보드를 켭니다. 잠시 뒤 브라우저가 열립니다.
echo   이 창은 예약이 끝날 때까지 닫지 마세요. (최소화는 괜찮습니다)
echo   끝내려면 이 창에서 Ctrl+C 를 누르거나 창을 닫으세요.
echo.
node src\ui-server.js %*
if errorlevel 1 goto :fail
goto :end

:fail
echo.
echo   문제가 생겨 멈췄습니다. 위의 메시지를 확인하세요.
pause
:end
endlocal
