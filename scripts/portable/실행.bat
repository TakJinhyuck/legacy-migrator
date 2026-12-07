@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title legacy-migrator

rem 포터블 Node(runtime\node.exe)가 있으면 우선 사용하고, 없으면 시스템 node 를 사용합니다.
set "NODE_EXE="
if exist "%~dp0runtime\node.exe" set "NODE_EXE=%~dp0runtime\node.exe"
if not defined NODE_EXE (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE_EXE=node"
)

if not defined NODE_EXE (
  echo.
  echo [안내] Node.js 를 찾을 수 없어 실행할 수 없습니다.
  echo.
  echo   해결 방법 중 하나를 선택해 주세요.
  echo   1. 사내 소프트웨어 포털 또는 https://nodejs.org 에서 Node.js 20 이상 LTS 를 설치한 뒤 다시 실행
  echo   2. 담당자에게 포터블 Node 를 받아 이 폴더의 runtime 폴더에 node.exe 로 넣은 뒤 다시 실행
  echo.
  pause
  exit /b 1
)

"%NODE_EXE%" "%~dp0launcher.cjs" %*
if errorlevel 1 (
  echo.
  echo [오류] 실행 중 문제가 발생했습니다. 위의 메시지를 확인해 주세요.
  echo        README-배포가이드.md 의 문제 해결 항목도 참고해 주세요.
  echo.
  pause
)
endlocal
