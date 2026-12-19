@echo off
chcp 65001 >nul
setlocal
title 양벌 예약 도우미 - 처음 설치
cd /d "%~dp0"

echo.
echo ============================================
echo   양벌 테니스 돔 예약 도우미 - 처음 설치
echo ============================================
echo.

rem ── 1. Node.js 확인 ──────────────────────────
where node >nul 2>nul
if errorlevel 1 goto :no_node
node -e "process.exit(+process.versions.node.split('.')[0]>=20?0:1)"
if errorlevel 1 goto :old_node
for /f "delims=" %%v in ('node --version') do echo [1/3] Node.js %%v 확인
goto :npm_install

:no_node
echo [1/3] Node.js가 설치되어 있지 않습니다.
goto :ask_node
:old_node
for /f "delims=" %%v in ('node --version') do echo [1/3] Node.js %%v 는 너무 오래됐습니다. 20 이상이 필요합니다.
:ask_node
echo.
set /p ANS=     지금 Node.js를 설치할까요? (Y/N) :
if /i not "%ANS%"=="Y" (
  echo.
  echo     https://nodejs.org 에서 LTS 버전을 설치한 뒤 이 파일을 다시 실행하세요.
  goto :fail
)
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
if errorlevel 1 (
  echo.
  echo     자동 설치에 실패했습니다. https://nodejs.org 에서 LTS 버전을 설치하세요.
  goto :fail
)
echo.
echo     Node.js 설치가 끝났습니다.
echo     이 창을 닫고 setup.cmd 를 한 번 더 실행하세요. (새로 열어야 설치가 반영됩니다)
goto :end

rem ── 2. 부품 설치 ─────────────────────────────
:npm_install
echo.
echo [2/3] 필요한 부품을 설치합니다. (1~2분 걸릴 수 있습니다)
call npm install --no-fund --no-audit
if errorlevel 1 (
  echo.
  echo     부품 설치에 실패했습니다. 인터넷 연결을 확인하고 다시 실행하세요.
  goto :fail
)

rem ── 3. 계정 파일 ─────────────────────────────
echo.
if exist "config\account.json" (
  echo [3/3] 계정 파일 config\account.json 이 이미 있습니다. 그대로 둡니다.
  echo       아이디나 비밀번호를 바꾸려면 메모장으로 이 파일을 여세요.
  goto :done
)
copy /y "config\account.example.json" "config\account.json" >nul
echo [3/3] 계정 파일을 만들었습니다. 곧 메모장이 열립니다.
echo       "아이디", "비밀번호" 자리에 예약 사이트 아이디와 비밀번호를 넣고
echo       저장(Ctrl+S)한 뒤 메모장을 닫으세요.
echo.
pause
notepad "config\account.json"
node -e "const a=require('./config/account.json');process.exit(!a.userId||!a.password||a.userId==='아이디'||a.password==='비밀번호'?0:1)" 2>nul
if not errorlevel 1 (
  echo.
  echo     계정 파일에 아직 예시 값이 남아 있습니다.
  echo     메모장으로 config\account.json 을 열어 고친 뒤 사용하세요.
)

:done
echo.
echo ============================================
echo   설치가 끝났습니다.
echo   이제 run.cmd 를 더블클릭하면 대시보드가 열립니다.
echo   처음이면 대시보드에서 [시험 실행]으로 한 번 연습해 보세요.
echo ============================================
goto :end

:fail
echo.
echo   설치를 마치지 못했습니다.
:end
echo.
pause
endlocal
