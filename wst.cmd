@echo off
rem wst: the workflow's commands. Only `wst dev` is built so far (plan 6e.4, dev\dev.mts); the rest come with the kernel (Phases 7 and 8).
if /i not "%~1"=="dev" (
  echo wst: only "wst dev" is built so far. Try: wst dev
  exit /b 2
)
node --no-warnings --experimental-strip-types "%~dp0dev\dev.mts" %*
