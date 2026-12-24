# Opens the window on real folders, drives it with keys, and keeps pictures. Run on a test machine only.
param([string]$Exe, [string]$Out)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class W {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int t, bool r);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
}
'@
New-Item -ItemType Directory -Force $Out | Out-Null
function Save-Screen($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0, 0, 0, 0, $i.Size); $i.Save("$Out\$name.png"); $g.Dispose(); $i.Dispose()
}
function Send($keys, $ms = 700) { [System.Windows.Forms.SendKeys]::SendWait($keys); Start-Sleep -Milliseconds $ms }
function Title { $s = New-Object System.Text.StringBuilder 300; [void][W]::GetWindowText($p.MainWindowHandle, $s, 300); $s.ToString() }
function Expect($what, $is) { if (-not $is) { Save-Screen 'failed'; throw "failed: $what (title '$(Title)')" }; "ok: $what" }

(New-Object -ComObject Shell.Application).MinimizeAll(); Start-Sleep 1
# No tilde: SendKeys would press Enter for it, and a short temporary path has one.
$root = "C:\rx-window"; New-Item -ItemType Directory -Force "$root\inner\deep" | Out-Null
'hello' | Set-Content "$root\inner\deep\needle.txt"; 1..60 | ForEach-Object { "x" * $_ | Set-Content "$root\file $_.txt" }

$p = Start-Process $Exe -ArgumentList $env:WINDIR -PassThru
$null = $p.WaitForInputIdle(10000); Start-Sleep 2; $p.Refresh()
[void][W]::MoveWindow($p.MainWindowHandle, 10, 10, 1000, 700, $true); [void][W]::SetForegroundWindow($p.MainWindowHandle); Start-Sleep 1
Save-Screen '1-windows'
Expect 'title names the folder' ((Title) -like 'Windows*')
Send 'system32'; Send '{ENTER}' 1500; Save-Screen '2-system32'
Expect 'typing a name and Enter opens it' ((Title) -like 'System32*')
Send '^f' 200; Send 'net' 900; Save-Screen '3-filter'
Send '{ESC}'; Send '%{LEFT}' 1000; Expect 'Alt+Left goes back' ((Title) -like 'Windows*')
Send '%{UP}' 1000; Expect 'Alt+Up goes to the parent' ((Title) -like 'C:\*')
Send '^l' 200; Send "$root{ENTER}" 1200; Expect 'the address bar opens a path' ((Title) -like 'rx-window*'); Save-Screen '4-numbers'
Send '^f' 200; Send 'needle{ENTER}' 1200; Save-Screen '5-search'
Send '{ESC}' 900; Send '^+n' 1200; Expect 'Ctrl+Shift+N makes a folder' (Test-Path "$root\New folder")
'late' | Set-Content "$root\0 appears by itself.txt"; Start-Sleep 2; Save-Screen '6-watched'
Send '{HOME}'; Send '{DOWN}{DOWN}'
# The menu runs its own loop, so the keys for it are posted and not waited for.
[W]::PostMessage($p.MainWindowHandle, 0x7b, $p.MainWindowHandle, [IntPtr](-1)) | Out-Null; Start-Sleep 3; Save-Screen '7-menu'
Send '{ESC}' 500; Send '{ESC}' 900
Send '{HOME}'; Send '{END}' 500; Send '{F5}' 900; Save-Screen '7b-end'
Send '^l' 200; Send 'C:\no such folder{ENTER}' 900; Save-Screen '8-missing'
New-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' AppsUseLightTheme -Value 0 -PropertyType DWord -Force | Out-Null
$d = Start-Process $Exe -ArgumentList "$env:WINDIR\System32" -PassThru; Start-Sleep 3; $d.Refresh()
[void][W]::MoveWindow($d.MainWindowHandle, 10, 10, 1000, 700, $true); Start-Sleep 1; Save-Screen '9-dark'
Expect 'both windows still run' (-not $p.HasExited -and -not $d.HasExited)
$p.Refresh(); "memory: private {0:n1} MB, working set {1:n1} MB" -f ($p.PrivateMemorySize64 / 1MB), ($p.WorkingSet64 / 1MB)
$p.CloseMainWindow() | Out-Null; $d.CloseMainWindow() | Out-Null; Start-Sleep 1
Expect 'both close' ($p.HasExited -and $d.HasExited)
