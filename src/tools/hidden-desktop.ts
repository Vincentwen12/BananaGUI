import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { bananaHome } from '../config/config.ts';

const execFileAsync = promisify(execFile);

/** Windows 用隐藏桌面，Linux 用 Xvfb；macOS 暂无系统级隐藏桌面。 */
let enabled =
  (process.platform === 'win32' || process.platform === 'linux') &&
  process.env['BANANA_DESKTOP_ISOLATION'] !== '0';
const DESKTOP_NAME = 'BananaAgentDesktop';

export function setDesktopIsolation(on: boolean): void {
  enabled = (process.platform === 'win32' || process.platform === 'linux') && on;
}

export function desktopIsolationEnabled(): boolean {
  return enabled;
}

const HIDDEN_ACTION = String.raw`
param(
  [Parameter(Mandatory=$true)][string]$PayloadFile,
  [Parameter(Mandatory=$true)][string]$ResultFile
)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -ReferencedAssemblies System.Drawing @"
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
public class HDN {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  public static bool Shot(long hwnd, string path) {
    RECT r; GetWindowRect((IntPtr)hwnd, out r);
    int w = Math.Max(1, r.Right - r.Left), h = Math.Max(1, r.Bottom - r.Top);
    using (var bmp = new Bitmap(w, h)) using (var g = Graphics.FromImage(bmp)) {
      IntPtr hdc = g.GetHdc(); bool ok = PrintWindow((IntPtr)hwnd, hdc, 2); g.ReleaseHdc(hdc);
      bmp.Save(path, ImageFormat.Png); return ok;
    }
  }
  public static void Click(long hwnd, int x, int y, bool right) {
    POINT p; p.X = x; p.Y = y; ScreenToClient((IntPtr)hwnd, ref p);
    long lp = ((long)(p.Y & 0xFFFF) << 16) | (uint)(p.X & 0xFFFF);
    uint down = right ? 0x0204u : 0x0201u, up = right ? 0x0205u : 0x0202u;
    PostMessage((IntPtr)hwnd, down, (IntPtr)1, (IntPtr)lp);
    PostMessage((IntPtr)hwnd, up, IntPtr.Zero, (IntPtr)lp);
  }
  public static void Wheel(long hwnd, int delta, int x, int y) {
    long lp = ((long)(y & 0xFFFF) << 16) | (uint)(x & 0xFFFF);
    PostMessage((IntPtr)hwnd, 0x020A, (IntPtr)((long)delta << 16), (IntPtr)lp);
  }
  public static void Key(long hwnd, int vk, bool up) {
    PostMessage((IntPtr)hwnd, up ? 0x0101u : 0x0100u, (IntPtr)vk, IntPtr.Zero);
  }
  public static void Char(long hwnd, int ch) {
    PostMessage((IntPtr)hwnd, 0x0102u, (IntPtr)ch, (IntPtr)1);
  }
  public static void Close(long hwnd) { PostMessage((IntPtr)hwnd, 0x0010u, IntPtr.Zero, IntPtr.Zero); }
}
"@
$payload = Get-Content -Raw -LiteralPath $PayloadFile | ConvertFrom-Json
$action = [string]$payload.action
$AE = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]

function Out-Result($value) {
  $json = ConvertTo-Json -InputObject $value -Depth 6 -Compress
  [IO.File]::WriteAllText($ResultFile, $json, [Text.UTF8Encoding]::new($false))
}
function Get-RootWindows {
  $root = $AE::RootElement
  return $root.FindAll($TS::Children, [System.Windows.Automation.Condition]::TrueCondition)
}
function Get-TargetWindow {
  $pidValue = [int]$payload.pid
  foreach ($w in (Get-RootWindows)) {
    if ($w.Current.ProcessId -eq $pidValue -and $w.Current.ControlType -eq [System.Windows.Automation.ControlType]::Window) { return $w }
  }
  throw "找不到窗口 pid=$pidValue"
}
function Find-ByName($root, $name) {
  $cond = New-Object System.Windows.Automation.PropertyCondition($AE::NameProperty, [string]$name)
  return $root.FindFirst($TS::Descendants, $cond)
}
function Focus-Element($el) {
  try { $el.SetFocus() } catch {}
}
function Click-Element($root, $el, $right) {
  try {
    $inv = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    $inv.Invoke()
    return $true
  } catch {}
  $p = $el.GetClickablePoint()
  [HDN]::Click([long]$root.Current.NativeWindowHandle, [int]$p.X, [int]$p.Y, [bool]$right)
  return $true
}
function Get-InputElement($w) {
  $all = $w.FindAll($TS::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($c in $all) {
    $cls = ''
    try { $cls = $c.Current.ClassName } catch {}
    $type = $c.Current.ControlType
    if ($cls -match 'Edit|RichEdit|RICHEDIT' -or $type -eq [System.Windows.Automation.ControlType]::Edit -or $type -eq [System.Windows.Automation.ControlType]::Document) {
      return $c
    }
  }
  return $null
}
function Get-Vk($key) {
  $map = @{
    enter=13; return=13; tab=9; esc=27; escape=27; space=32; backspace=8; delete=46;
    left=37; up=38; right=39; down=40; home=36; end=35; pageup=33; pagedown=34;
    f1=112; f2=113; f3=114; f4=115; f5=116; f6=117; f7=118; f8=119; f9=120; f10=121; f11=122; f12=123
  }
  $k = $key.ToLower()
  if ($map.ContainsKey($k)) { return [int]$map[$k] }
  if ($k.Length -eq 1) { return [int][char]$k.ToUpper() }
  throw "不支持的按键: $key"
}

try {
  switch ($action) {
    'windows' {
      $items = @()
      foreach ($w in (Get-RootWindows)) {
        if ($w.Current.ControlType -ne [System.Windows.Automation.ControlType]::Window) { continue }
        if (-not $w.Current.Name) { continue }
        $procName = ''
        try { $procName = (Get-Process -Id $w.Current.ProcessId -ErrorAction Stop).ProcessName } catch {}
        $items += [pscustomobject]@{ pid=$w.Current.ProcessId; process=$procName; title=$w.Current.Name; self=$false }
      }
      Out-Result $items
    }
    'focus' {
      $w = Get-TargetWindow
      try { $w.SetFocus() } catch {}
      Out-Result @{ ok=$true; pid=$w.Current.ProcessId; title=$w.Current.Name }
    }
    'ui' {
      $w = Get-TargetWindow
      $all = $w.FindAll($TS::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
      $items = @()
      foreach ($el in $all) {
        if ($items.Count -ge 300) { break }
        if (-not $el.Current.Name) { continue }
        $r = $el.Current.BoundingRectangle
        $cls = ''
        try { $cls = $el.Current.ClassName } catch {}
        $items += [pscustomobject]@{ name=$el.Current.Name; type=$el.Current.ControlType.ProgrammaticName; cls=$cls; hwnd=$el.Current.NativeWindowHandle; enabled=$el.Current.IsEnabled; x=[int]$r.X; y=[int]$r.Y; w=[int]$r.Width; h=[int]$r.Height }
      }
      Out-Result $items
    }
    'launch' {
      if (-not $payload.path) { throw '缺少 path' }
      $target = [string]$payload.path
      if ($payload.args) { $p = Start-Process -FilePath $target -ArgumentList ([string]$payload.args) -PassThru }
      else { $p = Start-Process -FilePath $target -PassThru }
      Out-Result @{ ok=$true; pid=$p.Id }
    }
    'screenshot' {
      $path = [string]$payload.path
      if ($payload.pid) { $w = Get-TargetWindow; $hwnd = [long]$w.Current.NativeWindowHandle }
      else {
        $w = $null
        foreach ($candidate in (Get-RootWindows)) {
          if ($candidate.Current.ControlType -eq [System.Windows.Automation.ControlType]::Window -and $candidate.Current.Name -and $candidate.Current.ProcessId -ne $PID) { $w = $candidate; break }
        }
        if (-not $w) { throw '隔离桌面上没有可截图窗口，请指定 pid' }
        $hwnd = [long]$w.Current.NativeWindowHandle
      }
      if (-not [HDN]::Shot($hwnd, $path)) { throw '截图失败' }
      if ($payload.pid) { Out-Result @{ ok=$true; path=$path } }
      else { Out-Result @{ ok=$true; path=$path; note='隔离桌面未指定 pid，已截取当前窗口' } }
    }
    'click' {
      $w = Get-TargetWindow
      if ($payload.name) {
        $el = Find-ByName $w ([string]$payload.name)
        if (-not $el) { throw "找不到控件: $($payload.name)" }
        Focus-Element $el
        Click-Element $w $el ($payload.button -eq 'right') | Out-Null
      } else {
        if ($null -eq $payload.x -or $null -eq $payload.y) { throw '需要 name 或 x/y' }
        [HDN]::Click([long]$w.Current.NativeWindowHandle, [int]$payload.x, [int]$payload.y, ($payload.button -eq 'right'))
      }
      Start-Sleep -Milliseconds 250
      Out-Result @{ ok=$true; pid=$w.Current.ProcessId; title=$w.Current.Name }
    }
    'type' {
      $w = Get-TargetWindow
      $el = $null
      if ($payload.name) {
        $el = Find-ByName $w ([string]$payload.name)
        if (-not $el) { throw "找不到控件: $($payload.name)" }
        try {
          $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
          $vp.SetValue([string]$payload.text)
          if ($payload.submit) { [HDN]::Key([long]$w.Current.NativeWindowHandle, 13, $false); [HDN]::Key([long]$w.Current.NativeWindowHandle, 13, $true) }
          Out-Result @{ ok=$true }
          return
        } catch {}
        Focus-Element $el
      } else {
        try { $w.SetFocus() } catch {}
        try {
          $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
          if ($focused -and $focused.Current.ProcessId -eq $w.Current.ProcessId) { $el = $focused }
        } catch {}
        if (-not $el) { $el = Get-InputElement $w }
        if ($el) { Focus-Element $el }
      }
      $hwnd = [long]$w.Current.NativeWindowHandle
      if ($el -and $el.Current.NativeWindowHandle -ne 0) { $hwnd = [long]$el.Current.NativeWindowHandle }
      $text = [string]$payload.text
      foreach ($ch in $text.ToCharArray()) {
        if ($ch -eq [char]10 -or $ch -eq [char]13) {
          [HDN]::Key($hwnd, 13, $false); [HDN]::Key($hwnd, 13, $true)
        } else {
          [HDN]::Char($hwnd, [int]$ch)
        }
      }
      if ($payload.submit) { [HDN]::Key($hwnd, 13, $false); [HDN]::Key($hwnd, 13, $true) }
      Start-Sleep -Milliseconds 200
      $cls = ''
      if ($el) { try { $cls = $el.Current.ClassName } catch {} }
      Out-Result @{ ok=$true; hwnd=$hwnd; cls=$cls }
    }
    'key' {
      $w = Get-TargetWindow
      $keys = [string]$payload.keys
      if ($keys -match '^(?i)alt\+f4$') {
        [HDN]::Close([long]$w.Current.NativeWindowHandle)
        Out-Result @{ ok=$true }
        return
      }
      $parts = $keys.Split('+') | ForEach-Object { $_.Trim() } | Where-Object { $_ }
      $key = $parts[-1]
      $mods = @()
      if ($parts.Count -gt 1) { $mods = $parts[0..($parts.Count-2)] }
      $modVk = @{ ctrl=17; control=17; shift=16; alt=18; cmd=91; meta=91; super=91 }
      $el = $null
      try {
        $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
        if ($focused -and $focused.Current.ProcessId -eq $w.Current.ProcessId) { $el = $focused }
      } catch {}
      if (-not $el) { $el = Get-InputElement $w }
      $hwnd = [long]$w.Current.NativeWindowHandle
      if ($el -and $el.Current.NativeWindowHandle -ne 0) { $hwnd = [long]$el.Current.NativeWindowHandle }
      $codes = @()
      foreach ($m in $mods) { if ($modVk.ContainsKey($m.ToLower())) { $codes += [int]$modVk[$m.ToLower()] } }
      $vk = Get-Vk $key
      foreach ($code in $codes) { [HDN]::Key($hwnd, $code, $false) }
      [HDN]::Key($hwnd, $vk, $false)
      [HDN]::Key($hwnd, $vk, $true)
      [array]::Reverse($codes)
      foreach ($code in $codes) { [HDN]::Key($hwnd, $code, $true) }
      Start-Sleep -Milliseconds 200
      Out-Result @{ ok=$true }
    }
    'scroll' {
      $w = Get-TargetWindow
      $rect = New-Object HDN+RECT
      [HDN]::GetWindowRect([IntPtr]([long]$w.Current.NativeWindowHandle), [ref]$rect) | Out-Null
      $amount = [Math]::Min(20, [Math]::Abs([int]$payload.amount))
      $delta = if ([int]$payload.amount -gt 0) { -120 } else { 120 }
      $cx = [int](($rect.Left + $rect.Right) / 2)
      $cy = [int](($rect.Top + $rect.Bottom) / 2)
      for ($i = 0; $i -lt $amount; $i++) { [HDN]::Wheel([long]$w.Current.NativeWindowHandle, $delta, $cx, $cy) }
      Out-Result @{ ok=$true }
    }
    'close' {
      $w = Get-TargetWindow
      try {
        $wp = $w.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)
        $wp.Close()
      } catch {
        [HDN]::Close([long]$w.Current.NativeWindowHandle)
      }
      Out-Result @{ ok=$true }
    }
    'clipboard_get' {
      Out-Result @{ text = [System.Windows.Forms.Clipboard]::GetText() }
    }
    'clipboard_set' {
      [System.Windows.Forms.Clipboard]::SetText([string]$payload.text)
      Out-Result @{ ok=$true }
    }
    default { throw "未知动作: $action" }
  }
} catch {
  Out-Result @{ error = $_.Exception.Message }
}
`;

const HIDDEN_LAUNCH = String.raw`
param(
  [Parameter(Mandatory=$true)][string]$Desktop,
  [Parameter(Mandatory=$true)][string]$Helper,
  [Parameter(Mandatory=$true)][string]$PayloadFile,
  [Parameter(Mandatory=$true)][string]$ResultFile,
  [int]$TimeoutMs = 45000
)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class HLAUNCH {
  [StructLayout(LayoutKind.Sequential)]
  public struct STARTUPINFO {
    public int cb; public IntPtr lpReserved; public IntPtr lpDesktop; public IntPtr lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)] public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [DllImport("user32.dll", SetLastError=true, ExactSpelling=true)] public static extern IntPtr CreateDesktopW(IntPtr name, IntPtr device, IntPtr devmode, int flags, uint access, IntPtr sa);
  [DllImport("user32.dll", SetLastError=true, ExactSpelling=true)] public static extern IntPtr OpenDesktopW(IntPtr name, int flags, bool inherit, uint access);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);
  [DllImport("kernel32.dll", SetLastError=true, ExactSpelling=true)] public static extern bool CreateProcessW(IntPtr app, IntPtr cmd, IntPtr pa, IntPtr ta, bool inherit, int flags, IntPtr env, IntPtr cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll")] public static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] public static extern bool TerminateProcess(IntPtr h, uint code);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
  static IntPtr S(string s) { return s == null ? IntPtr.Zero : Marshal.StringToHGlobalUni(s); }
  public static int Run(string desktop, string command) {
    IntPtr n = S(desktop);
    IntPtr desk = OpenDesktopW(n, 0, false, 0x000F01FF);
    if (desk == IntPtr.Zero) { desk = CreateDesktopW(n, IntPtr.Zero, IntPtr.Zero, 0, 0x000F01FF, IntPtr.Zero); }
    if (desk == IntPtr.Zero) { int e = Marshal.GetLastWin32Error(); Marshal.FreeHGlobal(n); throw new Exception("CreateDesktop failed " + e); }
    IntPtr cmd = S(command);
    STARTUPINFO si = new STARTUPINFO(); si.cb = Marshal.SizeOf(typeof(STARTUPINFO)); si.lpDesktop = n;
    PROCESS_INFORMATION pi;
    if (!CreateProcessW(IntPtr.Zero, cmd, IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, IntPtr.Zero, ref si, out pi)) {
      int e = Marshal.GetLastWin32Error(); Marshal.FreeHGlobal(n); Marshal.FreeHGlobal(cmd); CloseDesktop(desk); throw new Exception("CreateProcess failed " + e);
    }
    uint wait = WaitForSingleObject(pi.hProcess, (uint)$TimeoutMs);
    if (wait == 0x102) { TerminateProcess(pi.hProcess, 1); }
    CloseHandle(pi.hProcess); CloseHandle(pi.hThread); CloseDesktop(desk);
    Marshal.FreeHGlobal(n); Marshal.FreeHGlobal(cmd);
    return wait == 0x102 ? 2 : 1;
  }
}
"@
$command = '"' + (Get-Command powershell.exe).Source + '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $Helper + '" -PayloadFile "' + $PayloadFile + '" -ResultFile "' + $ResultFile + '"'
[HLAUNCH]::Run($Desktop, $command) | Out-Null
`;

let scriptsReady = false;

async function ensureScripts(): Promise<{ helper: string; launcher: string }> {
  const dir = join(bananaHome(), 'hidden-desktop');
  await mkdir(dir, { recursive: true });
  const helper = join(dir, 'hidden-action.ps1');
  const launcher = join(dir, 'hidden-launch.ps1');
  if (!scriptsReady) {
    await writeFile(helper, `\uFEFF${HIDDEN_ACTION}`, 'utf8');
    await writeFile(launcher, `\uFEFF${HIDDEN_LAUNCH}`, 'utf8');
    scriptsReady = true;
  }
  return { helper, launcher };
}

let seq = 0;
const launchedPids = new Set<number>();

process.once('exit', () => {
  for (const pid of launchedPids) {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch {
      /* ignore */
    }
  }
});

/** 在独立 Windows 桌面上执行一次桌面动作，用户当前桌面不会出现窗口。 */
let linuxDisplay: { env: NodeJS.ProcessEnv; xvfb: ChildProcess; wm: ChildProcess | null } | null = null;

async function which(command: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('which', [command], { timeout: 5_000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** Linux：起一个 Xvfb 虚拟显示 + 窗口管理器，桌面操作全部在 :9x 上完成。 */
export async function linuxIsolationEnv(): Promise<NodeJS.ProcessEnv> {
  if (process.platform !== 'linux') throw new Error('Linux 独立桌面只在 Linux 上可用');
  if (linuxDisplay) return linuxDisplay.env;
  const missing: string[] = [];
  const xvfbPath = await which('Xvfb');
  if (!xvfbPath) missing.push('Xvfb');
  const wmNames = ['openbox', 'fluxbox', 'icewm', 'metacity'];
  let wmPath: string | null = null;
  let wmName = '';
  for (const name of wmNames) {
    const found = await which(name);
    if (found) {
      wmPath = found;
      wmName = name;
      break;
    }
  }
  if (!wmPath) missing.push('openbox/fluxbox');
  for (const tool of ['wmctrl', 'xdotool', 'import']) {
    if (!(await which(tool))) missing.push(tool === 'import' ? 'imagemagick' : tool);
  }
  if (missing.length) {
    throw new Error(
      `Linux 独立桌面缺少依赖：${missing.join('、')}。请安装，例如：sudo apt install xvfb openbox wmctrl xdotool imagemagick`,
    );
  }

  let display = '';
  let xvfb: ChildProcess | null = null;
  for (let n = 90; n <= 110; n += 1) {
    if (existsSync(`/tmp/.X11-unix/X${n}`)) continue;
    const child = spawn(xvfbPath!, [`:${n}`, '-screen', '0', '1600x1000x24', '-ac', '-nolisten', 'tcp'], {
      stdio: 'ignore',
    });
    let exited = false;
    child.once('exit', () => {
      exited = true;
    });
    for (let i = 0; i < 30; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (existsSync(`/tmp/.X11-unix/X${n}`)) break;
      if (exited) break;
    }
    if (!exited && existsSync(`/tmp/.X11-unix/X${n}`)) {
      display = `:${n}`;
      xvfb = child;
      break;
    }
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
  if (!display || !xvfb) throw new Error('无法启动 Xvfb 虚拟显示');

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DISPLAY: display,
    GDK_BACKEND: 'x11',
    QT_QPA_PLATFORM: 'xcb',
    SDL_VIDEODRIVER: 'x11',
  };
  delete env['WAYLAND_DISPLAY'];
  const wm = spawn(wmPath!, [], { env, stdio: 'ignore' });
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (wm.exitCode !== null) {
    try {
      xvfb.kill();
    } catch {
      /* ignore */
    }
    throw new Error(`窗口管理器 ${wmName} 启动失败`);
  }
  linuxDisplay = { env, xvfb, wm };
  process.once('exit', () => {
    try {
      wm.kill();
      xvfb!.kill();
    } catch {
      /* ignore */
    }
  });
  return env;
}

export async function runHiddenDesktop(action: string, payload: Record<string, unknown>): Promise<unknown> {
  if (!enabled) throw new Error('独立桌面未启用');
  if (process.platform !== 'win32') throw new Error('独立桌面只在 Windows 上可用');
  const { helper, launcher } = await ensureScripts();
  const dir = join(bananaHome(), 'hidden-desktop');
  seq += 1;
  const id = `${process.pid}-${Date.now().toString(36)}-${seq}`;
  const payloadFile = join(dir, `payload-${id}.json`);
  const resultFile = join(dir, `result-${id}.json`);
  try {
    await writeFile(payloadFile, JSON.stringify({ action, ...payload }), 'utf8');
    await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        launcher,
        '-Desktop',
        DESKTOP_NAME,
        '-Helper',
        helper,
        '-PayloadFile',
        payloadFile,
        '-ResultFile',
        resultFile,
        '-TimeoutMs',
        action === 'launch' ? '15000' : '45000',
      ],
      { timeout: 60_000, windowsHide: true, maxBuffer: 1024 * 1024 },
    );
    let raw = '';
    try {
      raw = await readFile(resultFile, 'utf8');
    } catch {
      throw new Error('独立桌面没有返回结果');
    }
    const text = raw.replace(/^\uFEFF/, '').trim();
    if (!text) throw new Error('独立桌面返回为空');
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (typeof parsed['error'] === 'string') throw new Error(parsed['error']);
    if (action === 'launch' && typeof parsed['pid'] === 'number') launchedPids.add(parsed['pid']);
    return parsed;
  } finally {
    await unlink(payloadFile).catch(() => {});
    await unlink(resultFile).catch(() => {});
  }
}
