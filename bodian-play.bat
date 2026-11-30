@echo off
REM One-click play: search a song and play it on a remote speaker via SSH.
REM Requires PuTTY plink.exe. Configure credentials via environment variables:
REM   set BODIAN_SSH_HOST=192.168.x.x
REM   set BODIAN_SSH_USER=root
REM   set BODIAN_SSH_PASS=<password>   (leave empty to use key-based auth)
REM Usage: bodian-play.bat "query" [quality: standard|high|lossless|hires]
setlocal

if "%~1"=="" (
  echo Usage: bodian-play.bat "query" [quality]
  exit /b 1
)
if "%BODIAN_SSH_HOST%"=="" (
  echo Error: set BODIAN_SSH_HOST first.
  exit /b 2
)
if "%BODIAN_SSH_USER%"=="" set "BODIAN_SSH_USER=root"

set "QUERY=%~1"
set "QUALITY=%~2"
if "%QUALITY%"=="" set "QUALITY=high"

set "PLINK=C:\Program Files\PuTTY\plink.exe"
if not exist "%PLINK%" set "PLINK=plink.exe"
set "CMD=/usr/local/bin/bodian_play '%QUERY%' %QUALITY%"

if "%BODIAN_SSH_PASS%"=="" (
  "%PLINK%" -batch -ssh %BODIAN_SSH_USER%@%BODIAN_SSH_HOST% "%CMD%"
) else (
  "%PLINK%" -batch -ssh -pw "%BODIAN_SSH_PASS%" %BODIAN_SSH_USER%@%BODIAN_SSH_HOST% "%CMD%"
)
exit /b %ERRORLEVEL%
