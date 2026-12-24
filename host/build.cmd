@rem Builds rxcli.exe and RattleExplorer.exe. dist\core has to be there first.
@echo off
where cl >nul 2>nul && goto build
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -property installationPath`) do call "%%i\VC\Auxiliary\Build\vcvars64.bat" >nul
:build
cd /d "%~dp0"
ml64 /nologo /c /Fo ..\dist\switch.obj switch.asm || exit /b 1
cl /nologo /O2 /W3 /MT /Fo..\dist\ /c engine.c || exit /b 1
cl /nologo /O2 /W3 /MT /D_CRT_SECURE_NO_WARNINGS /Fo..\dist\ cli.c ..\dist\engine.obj ..\dist\switch.obj /Fe:..\dist\rxcli.exe || exit /b 1
rc /nologo /fo ..\dist\app.res app.rc || exit /b 1
cl /nologo /O1 /W3 /MT /EHsc /std:c++17 /utf-8 /Fo..\dist\ app.cpp ..\dist\engine.obj ..\dist\switch.obj ..\dist\app.res /Fe:..\dist\RattleExplorer.exe ^
  /link /SUBSYSTEM:WINDOWS user32.lib gdi32.lib shell32.lib ole32.lib comctl32.lib shlwapi.lib dwmapi.lib advapi32.lib uuid.lib || exit /b 1
