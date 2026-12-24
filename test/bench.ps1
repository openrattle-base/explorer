# Compares Rattle Explorer with Windows's File Explorer on the same folders. Run on a test machine only.
#
# Both are measured from outside in the same way. A timer starts just before the program is told to open the
# folder, and stops at the first picture of its window after which nothing in the list changes for a second.
param([string]$Exe, [string]$Out, [int[]]$Sizes = @(100, 1000, 10000, 100000), [int]$Rounds = 7)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Diagnostics; using System.Drawing; using System.Drawing.Imaging; using System.Runtime.InteropServices; using System.Text; using System.Threading; using System.Collections.Generic;
public static class B {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
  [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr d, int x, int y, int w, int h, IntPtr s, int sx, int sy, uint op);
  [DllImport("kernel32.dll")] public static extern bool GetProcessTimes(IntPtr h, out long c, out long e, out long k, out long u);
  public static List<IntPtr> Windows(string cls) {
    var all = new List<IntPtr>();
    EnumWindows((h, l) => { var s = new StringBuilder(200); GetClassName(h, s, 200); if (s.ToString() == cls && IsWindowVisible(h)) all.Add(h); return true; }, IntPtr.Zero);
    return all;
  }
  public static IntPtr WaitNew(string cls, List<IntPtr> old, int ms) {
    var t = Stopwatch.StartNew();
    while (t.ElapsedMilliseconds < ms) { foreach (var h in Windows(cls)) if (!old.Contains(h)) return h; Thread.Sleep(1); }
    return IntPtr.Zero;
  }
  // The part of the screen that is watched: the list, from the start of the names to the types.
  public static Rectangle Area = new Rectangle(230, 230, 480, 330);
  static Bitmap image = new Bitmap(480, 330, PixelFormat.Format32bppRgb);
  static ulong Look() {
    using (var g = Graphics.FromImage(image)) { var d = g.GetHdc(); var s = GetDC(IntPtr.Zero); BitBlt(d, 0, 0, Area.Width, Area.Height, s, Area.X, Area.Y, 0x00CC0020); ReleaseDC(IntPtr.Zero, s); g.ReleaseHdc(d); }
    var bits = image.LockBits(new Rectangle(0, 0, 480, 330), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
    var data = new long[bits.Stride * 330 / 8]; Marshal.Copy(bits.Scan0, data, 0, data.Length); image.UnlockBits(bits);
    ulong hash = 14695981039346656037; int marks = 0; long first = data[0];
    foreach (var v in data) { hash = (hash ^ (ulong)v) * 1099511628211; if (v != first) marks++; }
    return marks < 300 ? 0 : hash; // 0: nothing but background
  }
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr d);
  public static ulong Now() { return Look(); }
  // Milliseconds from the timer's start to the last change, once the list shows something new and then rests.
  public static int Looks, Changes;
  public static double Settle(Stopwatch t, ulong before, int rest, int limit) {
    ulong last = before; double at = -1; Looks = Changes = 0;
    while (t.ElapsedMilliseconds < limit) {
      ulong now = Look(); double ms = t.Elapsed.TotalMilliseconds;
      Looks++;
      if (now != last) { Changes++; last = now; at = now == 0 || now == before ? -1 : ms; }
      if (at >= 0 && ms - at > rest) return at;
    }
    return -1;
  }
}
'@
New-Item -ItemType Directory -Force $Out | Out-Null
$root = 'C:\rx-bench'
$shell = New-Object -ComObject Shell.Application
$shell.MinimizeAll()
$kinds = 'txt', 'png', 'pdf', 'cs', 'zip', 'mp3', 'json', 'docx'
foreach ($n in $Sizes) {
  $dir = "$root\$n"; New-Item -ItemType Directory -Force $dir | Out-Null
  $r = New-Object Random 5
  for ($i = 0; $i -lt $n; $i++) {
    $path = "$dir\{0} {1}.{2}" -f ('report', 'IMG', 'song', 'Draft', 'data')[$r.Next(5)], $i, $kinds[$r.Next(8)]
    [IO.File]::WriteAllBytes($path, (New-Object byte[] $r.Next(600)))
  }
}
function Place($h) { [void][B]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, 1000, 700, 0x40); [void][B]::SetForegroundWindow($h) }
function Median($all) { $s = @($all | Sort-Object); if ($s.Count) { [math]::Round($s[[int][math]::Floor(($s.Count - 1) / 2)], 1) } }
function Picture($name) {
  $i = New-Object System.Drawing.Bitmap 1000, 700; $g = [System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0, 0, 0, 0, $i.Size); $i.Save("$Out\$name.png"); $g.Dispose(); $i.Dispose()
}
function Com-Window($h) { foreach ($w in $shell.Windows()) { if ([IntPtr]$w.HWND -eq $h) { return $w } } }

$rows = @()
foreach ($n in $Sizes) {
  $dir = "$root\$n"
  foreach ($app in 'Rattle Explorer', 'File Explorer') {
    $class = if ($app -eq 'Rattle Explorer') { 'RattleExplorer' } else { 'CabinetWClass' }
    $open = @(); $sort = @(); $memory = @(); $cpu = @()
    for ($round = 0; $round -le $Rounds; $round++) {
      $old = [B]::Windows($class)
      $before = [B]::Now()
      # File Explorer's process is always there, so its cost is the difference.
      $host_ = if ($app -eq 'File Explorer') { Get-Process explorer | Sort-Object WorkingSet64 -Descending | Select-Object -First 1 }
      $cpu0 = if ($host_) { $host_.TotalProcessorTime.TotalMilliseconds } else { 0 }
      $mem0 = if ($host_) { $host_.PrivateMemorySize64 } else { 0 }
      $t = [Diagnostics.Stopwatch]::StartNew()
      if ($host_) { $shell.Open($dir) } else { $p = [Diagnostics.Process]::Start($Exe, $dir) }
      $h = [B]::WaitNew($class, $old, 20000)
      if ($h -eq [IntPtr]::Zero) { throw "$app opened no window" }
      Place $h
      $ms = [B]::Settle($t, $before, 1000, 15000)
      if ($ms -lt 0) { "  $app, $n files, opening ${round}: nothing settled ($([B]::Looks) looks, $([B]::Changes) changes)"; Picture "$n-$($app -replace ' ', '-')-open-$round-failed" }
      if ($host_) { $p = $host_ }
      $p.Refresh()
      if ($round -gt 0) { # The first round only warms the caches.
        if ($ms -ge 0) { $open += $ms }
        $cpu += $p.TotalProcessorTime.TotalMilliseconds - $cpu0
        $memory += ($p.PrivateMemorySize64 - $mem0) / 1MB
      }
      if ($round -eq 1) { Picture "$n-$($app -replace ' ', '-')" }
      # Sort by size, largest first, and back by name.
      if ($round -eq $Rounds) {
        $view = if ($host_) { (Com-Window $h).Document }
        for ($i = 0; $i -le $Rounds; $i++) {
          $before = [B]::Now()
          $t = [Diagnostics.Stopwatch]::StartNew()
          if ($host_) { $view.SortColumns = if ($i % 2) { 'prop:System.ItemNameDisplay;' } else { 'prop:-System.Size;' } }
          else {
            # A click on the header: Size, or Name.
            $x = if ($i % 2) { 260 } else { 900 }
            $at = [IntPtr]((72 -shl 16) -bor $x)
            [void][B]::PostMessage($h, 0x201, [IntPtr]1, $at); [void][B]::PostMessage($h, 0x202, [IntPtr]0, $at)
          }
          $ms = [B]::Settle($t, $before, 1000, 15000)
          if ($ms -lt 0) { "  $app, $n files, sort ${i}: nothing settled ($([B]::Looks) looks, $([B]::Changes) changes)"; Picture "$n-$($app -replace ' ', '-')-sort-$i-failed" }
          if ($i -gt 0 -and $ms -ge 0) { $sort += $ms }
        }
        Picture "$n-$($app -replace ' ', '-')-sorted"
      }
      [void][B]::PostMessage($h, 0x10, [IntPtr]0, [IntPtr]0); Start-Sleep -Milliseconds 700
    }
    $row = [pscustomobject]@{ files = $n; app = $app; open_ms = Median $open; open_all = $open; sort_ms = Median $sort; sort_all = $sort; cpu_ms = Median $cpu; memory_mb = Median $memory }
    $rows += $row
    "{0,7} files  {1,-16} open {2,8} ms  sort {3,8} ms  cpu {4,8} ms  memory +{5} MB  ({6} and {7} samples)" -f $n, $app, $row.open_ms, $row.sort_ms, $row.cpu_ms, $row.memory_mb, $open.Count, $sort.Count
  }
}
$cpuName = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name
$os = Get-CimInstance Win32_OperatingSystem
@{ system = "$($os.Caption) $($os.Version)"; processor = $cpuName; cores = [Environment]::ProcessorCount; rounds = $Rounds; results = $rows } | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 "$Out\window.json"
