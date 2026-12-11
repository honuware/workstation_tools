@echo off
rem wst: the workflow's commands. `wst dev` is the Linux-container helper (plan 6e.4, dev\dev.mts);
rem everything else is the kernel (plan Phase 7, core\src\wst.ts), run from its TypeScript source.
if /i "%~1"=="dev" (
  node --no-warnings --experimental-strip-types "%~dp0dev\dev.mts" %*
  exit /b %ERRORLEVEL%
)
node --no-warnings --experimental-strip-types "%~dp0core\src\wst.ts" %*
exit /b %ERRORLEVEL%
