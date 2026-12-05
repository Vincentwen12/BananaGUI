import { execFile, spawn } from 'node:child_process';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { bananaHome } from '../config/config.ts';
import { fail, ok, type Tool, type ToolResult } from './types.ts';
import { saveScreenshot } from './screenshots.ts';
import { desktopIsolationEnabled, linuxIsolationEnv, runHiddenDesktop } from './hidden-desktop.ts';

const execFileAsync = promisify(execFile);

const WINDOWS_PS = String.raw`
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class BananaWin {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, int d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
"@
[BananaWin]::SetProcessDPIAware() | Out-Null
$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:BANANA_PAYLOAD)) | ConvertFrom-Json
$action = [string]$payload.action
function Out-Json($value) { Write-Output (ConvertTo-Json -InputObject $value -Compress -Depth 6) }
function Get-Target {
  if (-not $payload.pid) { throw "缺少 pid" }
  $pidValue = [int]$payload.pid
  if ($env:BANANA_SELF_PID -and $pidValue -eq [int]$env:BANANA_SELF_PID) { throw "禁止操作 BananaGUI 自身" }
  $p = Get-Process -Id $pidValue -ErrorAction Stop
  $info = Get-CimInstance Win32_Process -Filter "ProcessId=$pidValue" -ErrorAction SilentlyContinue
  $cmd = [string]$info.CommandLine
  $exe = [string]$p.Path
  if ($p.MainWindowTitle -match 'BananaGUI' -or $cmd -match '(?i)BananaCLI[\\/]gui|banana-gui' -or $exe -match '(?i)banana-gui') {
    throw "禁止操作 BananaGUI 自身窗口"
  }
  if ($p.MainWindowHandle -eq 0) { throw "窗口不可用" }
  return $p
}
function Focus-Target($p) {
  [BananaWin]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
  [BananaWin]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
  Start-Sleep -Milliseconds 180
  $fg = [BananaWin]::GetForegroundWindow()
  $fgPid = 0
  [BananaWin]::GetWindowThreadProcessId($fg, [ref]$fgPid) | Out-Null
  if ($fgPid -ne $p.Id) { throw "目标窗口没有获得焦点，操作已中止" }
}
function Get-Roots($p) {
  # 主窗口之外还有对话框 / 弹出窗口，按进程枚举所有顶层窗口。
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $p.Id)
  $roots = [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)
  if ($roots.Count -eq 0) { return @([System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)) }
  return $roots
}
function Find-Name($p, $name) {
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, [string]$name)
  foreach ($root in (Get-Roots $p)) {
    $el = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
    if ($el) { return $el }
  }
  throw "找不到控件: $name"
}
switch ($action) {
  'windows' {
    $selfPid = if ($env:BANANA_SELF_PID) { [int]$env:BANANA_SELF_PID } else { -1 }
    $list = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object {
      [pscustomobject]@{
        pid=$_.Id
        process=$_.ProcessName
        title=$_.MainWindowTitle
        self=($_.MainWindowTitle -match 'BananaGUI' -or $_.Id -eq $selfPid)
      }
    }
    Out-Json $list
  }
  'focus' { $p = Get-Target; Focus-Target $p; Out-Json @{ ok=$true; pid=$p.Id; title=$p.MainWindowTitle } }
  'close' { $p = Get-Target; $ok = $p.CloseMainWindow(); Start-Sleep -Milliseconds 500; if ($ok) { Out-Json @{ ok=$true } } else { throw "关闭失败" } }
  'launch' {
    if (-not $payload.path) { throw "缺少 path" }
    $ErrorActionPreference = 'Stop'
    $target = [string]$payload.path
    if ($payload.args) {
      Start-Process -FilePath $target -ArgumentList ([string]$payload.args)
    } else {
      Start-Process -FilePath $target
    }
    Out-Json @{ ok=$true }
  }
  'screenshot' {
    [BananaWin+RECT]$rect = New-Object BananaWin+RECT
    $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
    if ($payload.pid) {
      $p = Get-Target
      [BananaWin]::GetWindowRect($p.MainWindowHandle, [ref]$rect) | Out-Null
      $bounds = New-Object System.Drawing.Rectangle($rect.Left, $rect.Top, ($rect.Right-$rect.Left), ($rect.Bottom-$rect.Top))
    }
    $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bmp.Size)
    $path = [string]$payload.path
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    Out-Json @{ ok=$true; path=$path; width=$bounds.Width; height=$bounds.Height }
  }
  'ui' {
    $p = Get-Target
    $items = @()
    foreach ($root in (Get-Roots $p)) {
      if ($items.Count -ge 300) { break }
      $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
      foreach ($el in $all) {
        if ($items.Count -ge 300) { break }
        $name = $el.Current.Name
        if (-not $name) { continue }
        $r = $el.Current.BoundingRectangle
        $items += [pscustomobject]@{ name=$name; type=$el.Current.ControlType.ProgrammaticName; enabled=$el.Current.IsEnabled; x=[int]$r.X; y=[int]$r.Y; w=[int]$r.Width; h=[int]$r.Height }
      }
    }
    Out-Json $items
  }
  'click' {
    $p = Get-Target; Focus-Target $p
    if ($payload.name) {
      $el = Find-Name $p $payload.name
      try {
        $inv = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
        $inv.Invoke()
      } catch {
        $r = $el.Current.BoundingRectangle
        [BananaWin]::SetCursorPos([int]($r.X + $r.Width/2), [int]($r.Y + $r.Height/2)) | Out-Null
        [BananaWin]::mouse_event(0x02,0,0,0,[UIntPtr]::Zero); [BananaWin]::mouse_event(0x04,0,0,0,[UIntPtr]::Zero)
      }
    } else {
      [BananaWin]::SetCursorPos([int]$payload.x, [int]$payload.y) | Out-Null
      $flags = if ($payload.button -eq 'right') { @(0x08,0x10) } else { @(0x02,0x04) }
      [BananaWin]::mouse_event($flags[0],0,0,0,[UIntPtr]::Zero); [BananaWin]::mouse_event($flags[1],0,0,0,[UIntPtr]::Zero)
    }
    Start-Sleep -Milliseconds 250
    Out-Json @{ ok=$true; pid=$p.Id; title=$p.MainWindowTitle }
  }
  'type' {
    $p = Get-Target; Focus-Target $p
    $text = [string]$payload.text
    $done = $false
    if ($payload.name) {
      $el = Find-Name $p $payload.name
      try { $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($text); $done = $true } catch {}
    }
    if (-not $done) {
      if ($text -match '[^\x00-\x7F]') {
        # SendKeys 打不出中文/emoji，走剪贴板粘贴，再还原原剪贴板。
        $old = $null
        try { $old = Get-Clipboard -Raw } catch {}
        Set-Clipboard -Value $text
        [System.Windows.Forms.SendKeys]::SendWait('^v')
        Start-Sleep -Milliseconds 300
        try { if ($old) { Set-Clipboard -Value $old } else { Set-Clipboard -Value '' } } catch {}
      } else {
        $escaped = [regex]::Replace($text, '([+^%~(){}\[\]])', '{$1}')
        [System.Windows.Forms.SendKeys]::SendWait($escaped)
      }
    }
    if ($payload.submit) { [System.Windows.Forms.SendKeys]::SendWait('{ENTER}') }
    Start-Sleep -Milliseconds 200
    Out-Json @{ ok=$true }
  }
  'key' {
    $p = Get-Target; Focus-Target $p
    [System.Windows.Forms.SendKeys]::SendWait([string]$payload.keys)
    Start-Sleep -Milliseconds 200
    Out-Json @{ ok=$true }
  }
  'scroll' {
    $p = Get-Target; Focus-Target $p
    [BananaWin+RECT]$rect = New-Object BananaWin+RECT
    [BananaWin]::GetWindowRect($p.MainWindowHandle, [ref]$rect) | Out-Null
    [BananaWin]::SetCursorPos([int](($rect.Left + $rect.Right) / 2), [int](($rect.Top + $rect.Bottom) / 2)) | Out-Null
    $amount = [int]$payload.amount
    $delta = if ($amount -gt 0) { -120 } else { 120 }
    for ($i = 0; $i -lt [Math]::Abs($amount); $i++) {
      [BananaWin]::mouse_event(0x0800,0,0,$delta,[UIntPtr]::Zero)
    }
    Out-Json @{ ok=$true }
  }
  'clipboard_get' { Out-Json @{ text = (Get-Clipboard -Raw) } }
  'clipboard_set' { Set-Clipboard -Value ([string]$payload.text); Out-Json @{ ok=$true } }
  default { throw "未知动作: $action" }
}
`;

async function win(action: string, payload: Record<string, unknown> = {}): Promise<any> {
  const encoded = Buffer.from(JSON.stringify({ action, ...payload }), 'utf8').toString('base64');
  const { stdout, stderr } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_PS],
    { env: { ...process.env, BANANA_PAYLOAD: encoded, BANANA_SELF_PID: String(process.pid) }, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 },
  );
  const text = stdout.trim();
  if (!text) throw new Error(stderr.trim() || '桌面操作没有返回结果');
  try {
    return JSON.parse(text.split(/\r?\n/).pop()!);
  } catch {
    return text;
  }
}

const MAC_KEY_CODES: Record<string, number> = {
  enter: 36,
  return: 36,
  tab: 48,
  esc: 53,
  escape: 53,
  space: 49,
  backspace: 51,
  delete: 51,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
  home: 115,
  end: 119,
  pageup: 116,
  pagedown: 121,
  f1: 122,
  f2: 120,
  f3: 99,
  f4: 118,
  f5: 96,
  f6: 97,
  f7: 98,
  f8: 100,
  f9: 101,
  f10: 109,
  f11: 103,
  f12: 111,
};

const LINUX_KEYS: Record<string, string> = {
  enter: 'Return',
  return: 'Return',
  tab: 'Tab',
  esc: 'Escape',
  escape: 'Escape',
  space: 'space',
  backspace: 'BackSpace',
  delete: 'Delete',
  left: 'Left',
  right: 'Right',
  up: 'Up',
  down: 'Down',
  home: 'Home',
  end: 'End',
  pageup: 'Page_Up',
  pagedown: 'Page_Down',
  f1: 'F1',
  f2: 'F2',
  f3: 'F3',
  f4: 'F4',
  f5: 'F5',
  f6: 'F6',
  f7: 'F7',
  f8: 'F8',
  f9: 'F9',
  f10: 'F10',
  f11: 'F11',
  f12: 'F12',
};

function splitCombo(keys: string): { mods: string[]; key: string } {
  const parts = keys
    .split('+')
    .map((item) => item.trim())
    .filter(Boolean);
  const key = parts.pop() ?? '';
  return { mods: parts.map((item) => item.toLowerCase()), key };
}

function windowsKeys(keys: string): string {
  // 已经是 SendKeys 语法（^ % + 或 {KEY}）就直接用。
  if (/[\^%~(){}\[\]]/.test(keys)) return keys;
  const { mods, key } = splitCombo(keys);
  const prefix = mods
    .map((item) => (item === 'ctrl' || item === 'control' ? '^' : item === 'alt' || item === 'option' ? '%' : item === 'shift' ? '+' : ''))
    .join('');
  const special: Record<string, string> = {
    enter: '{ENTER}',
    return: '{ENTER}',
    tab: '{TAB}',
    esc: '{ESC}',
    escape: '{ESC}',
    space: ' ',
    backspace: '{BACKSPACE}',
    delete: '{DELETE}',
    left: '{LEFT}',
    right: '{RIGHT}',
    up: '{UP}',
    down: '{DOWN}',
    home: '{HOME}',
    end: '{END}',
    pageup: '{PGUP}',
    pagedown: '{PGDN}',
  };
  return prefix + (special[key.toLowerCase()] ?? (key.length === 1 ? key : `{${key.toUpperCase()}}`));
}

function macUsing(mods: string[]): string {
  const map: Record<string, string> = {
    ctrl: 'control down',
    control: 'control down',
    alt: 'option down',
    option: 'option down',
    shift: 'shift down',
    cmd: 'command down',
    command: 'command down',
    meta: 'command down',
  };
  const values = mods.map((item) => map[item]).filter(Boolean);
  return values.length ? ` using {${values.join(', ')}}` : '';
}

function linuxKeys(keys: string): string {
  const { mods, key } = splitCombo(keys);
  const modMap: Record<string, string> = {
    ctrl: 'ctrl',
    control: 'ctrl',
    alt: 'alt',
    option: 'alt',
    shift: 'shift',
    cmd: 'super',
    meta: 'super',
    super: 'super',
  };
  const name = LINUX_KEYS[key.toLowerCase()] ?? key;
  return [...mods.map((item) => modMap[item]).filter(Boolean), name].join('+');
}

function splitArgs(raw: string): string[] {
  const out: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw))) out.push(match[1] ?? match[2] ?? match[3] ?? '');
  return out.filter(Boolean);
}

function selfWindow(title: string, processName = ''): boolean {
  return /banana\s*gui/i.test(title) || /banana[-_\s]?gui/i.test(processName);
}

function pipeInput(
  command: string,
  args: string[],
  input: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, env });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${command} 退出码 ${code}`))));
    child.stdin.end(input);
  });
}

let macWindowsCache: {
  at: number;
  items: Array<{ pid: number; process: string; title: string; self: boolean }>;
} | null = null;

async function mac(action: string, payload: Record<string, unknown> = {}): Promise<any> {
  const osa = (script: string) =>
    execFileAsync('osascript', ['-e', script], { timeout: 20_000 }).then((r) => r.stdout.trim());

  const listWindows = async () => {
    if (macWindowsCache && Date.now() - macWindowsCache.at < 2000) return macWindowsCache.items;
    const script = `
set output to ""
tell application "System Events"
  repeat with proc in (application processes whose background only is false)
    set procName to name of proc
    set procPid to unix id of proc
    set winTitle to ""
    try
      if (count of windows of proc) > 0 then
        set candidate to name of window 1 of proc
        if candidate is not missing value then set winTitle to candidate
      end if
    end try
    if winTitle is "" or winTitle is missing value then set winTitle to procName
    set output to output & procPid & tab & procName & tab & winTitle & linefeed
  end repeat
end tell
return output`;
    const out = await osa(script);
    const items = out
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [pid, process = '', ...rest] = line.split('\t');
        const title = rest.join('\t');
        return { pid: Number(pid), process, title, self: selfWindow(title, process) };
      });
    macWindowsCache = { at: Date.now(), items };
    return items;
  };

  const guard = async () => {
    const pid = Number(payload.pid);
    const target = (await listWindows()).find((item) => item.pid === pid);
    if (!target) throw new Error('找不到窗口');
    if (target.self) throw new Error('禁止操作 BananaGUI 自身窗口');
    return target;
  };

  const focus = async () => {
    const target = await guard();
    await osa(
      `tell application "System Events" to set frontmost of (first application process whose unix id is ${target.pid}) to true`,
    );
    await new Promise((resolve) => setTimeout(resolve, 180));
    const front = await osa(
      'tell application "System Events" to get unix id of first application process whose frontmost is true',
    );
    if (Number(front) !== target.pid) throw new Error('目标窗口没有获得焦点，操作已中止');
    return target;
  };

  const clickNamed = async (name: string) => {
    const script = `
const se = Application('System Events');
const pid = ${Number(payload.pid)};
const name = ${JSON.stringify(name)};
const proc = se.applicationProcesses.whose({ unixId: pid })()[0];
if (!proc) throw new Error('找不到进程');
let found = null;
let visited = 0;
const walk = (el, depth) => {
  if (found || depth > 12 || visited > 800) return;
  visited += 1;
  let n = '';
  try { n = el.name() || ''; } catch (e) {}
  if (n === name) { found = el; return; }
  let kids = [];
  try { kids = el.uiElements(); } catch (e) {}
  for (const kid of kids) walk(kid, depth + 1);
};
try { walk(proc.windows[0], 0); } catch (e) {}
if (!found) throw new Error('找不到控件: ' + name);
let result = null;
try {
  found.actions.byName('AXPress').perform();
  result = { ok: true };
} catch (e) {
  const p = found.position();
  const s = found.size();
  result = { ok: false, x: p[0] + s[0] / 2, y: p[1] + s[1] / 2 };
}
JSON.stringify(result);`;
    const out = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', script], { timeout: 25_000 }).then(
      (r) => r.stdout.trim(),
    );
    const result = JSON.parse(out || '{}') as { ok?: boolean; x?: number; y?: number };
    if (result.ok) return;
    if (typeof result.x === 'number' && typeof result.y === 'number') {
      await osa(`tell application "System Events" to click at {${Math.round(result.x)}, ${Math.round(result.y)}}`);
      return;
    }
    throw new Error(`无法点击控件: ${name}`);
  };

  if (action === 'windows') return listWindows();

  if (action === 'focus') {
    const target = await focus();
    return { ok: true, pid: target.pid, title: target.title };
  }

  if (action === 'ui') {
    const script = `
const se = Application('System Events');
const pid = ${Number(payload.pid)};
const proc = se.applicationProcesses.whose({ unixId: pid })()[0];
if (!proc) throw new Error('找不到进程');
const out = [];
let visited = 0;
const walk = (el, depth) => {
  if (out.length >= 300 || depth > 12 || visited > 900) return;
  visited += 1;
  let name = '';
  try { name = el.name() || ''; } catch (e) {}
  let role = '';
  try { role = el.role() || ''; } catch (e) {}
  let pos = [0, 0];
  let size = [0, 0];
  try { pos = el.position(); size = el.size(); } catch (e) {}
  if (name) out.push({ name, type: role, x: Math.round(pos[0]), y: Math.round(pos[1]), w: Math.round(size[0]), h: Math.round(size[1]) });
  let kids = [];
  try { kids = el.uiElements(); } catch (e) {}
  for (const kid of kids) walk(kid, depth + 1);
};
walk(proc.windows[0], 0);
JSON.stringify(out);`;
    const out = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', script], { timeout: 25_000 }).then(
      (r) => r.stdout.trim(),
    );
    return JSON.parse(out || '[]');
  }

  if (action === 'screenshot') {
    const path = String(payload.path);
    if (payload.pid) {
      const target = await guard();
      const pid = target.pid;
      const bounds = await osa(
        `tell application "System Events" to tell (first application process whose unix id is ${pid}) to tell window 1 to get {position, size}`,
      );
      const nums = bounds.split(',').map((item) => Number(item.trim()));
      if (nums.length >= 4 && nums.every((item) => Number.isFinite(item))) {
        const [x, y, w, h] = nums as [number, number, number, number];
        await execFileAsync('screencapture', ['-x', '-R', `${x},${y},${w},${h}`, path], { timeout: 20_000 });
        return { ok: true, path, width: w, height: h };
      }
    }
    await execFileAsync('screencapture', ['-x', path], { timeout: 20_000 });
    return { ok: true, path };
  }

  if (action === 'launch' && payload.path) {
    const args = splitArgs(String(payload.args ?? ''));
    await execFileAsync(
      'open',
      [String(payload.path), ...(args.length ? ['--args', ...args] : [])],
      { timeout: 20_000 },
    );
    macWindowsCache = null;
    return { ok: true };
  }

  if (action === 'type') {
    await focus();
    if (payload.name) await clickNamed(String(payload.name));
    const text = String(payload.text ?? '');
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (lines[index]) await osa(`tell application "System Events" to keystroke ${JSON.stringify(lines[index])}`);
      if (index < lines.length - 1) await osa('tell application "System Events" to key code 36');
    }
    if (payload.submit) await osa('tell application "System Events" to key code 36');
    return { ok: true };
  }

  if (action === 'key' && payload.keys) {
    await focus();
    const { mods, key } = splitCombo(String(payload.keys));
    const using = macUsing(mods);
    const code = MAC_KEY_CODES[key.toLowerCase()];
    if (code !== undefined) {
      await osa(`tell application "System Events" to key code ${code}${using}`);
    } else if (key.length === 1) {
      await osa(`tell application "System Events" to keystroke ${JSON.stringify(key)}${using}`);
    } else {
      throw new Error(`不支持的按键：${key}`);
    }
    return { ok: true };
  }

  if (action === 'click') {
    await focus();
    if (payload.button === 'right') throw new Error('macOS 暂不支持右键，请改用坐标左键或快捷键。');
    if (payload.name) {
      await clickNamed(String(payload.name));
      return { ok: true };
    }
    if (typeof payload.x !== 'number' || typeof payload.y !== 'number') throw new Error('需要 name 或 x/y');
    await osa(`tell application "System Events" to click at {${Math.round(payload.x)}, ${Math.round(payload.y)}}`);
    return { ok: true };
  }

  if (action === 'scroll') {
    await focus();
    const amount = Math.min(20, Math.abs(Number(payload.amount) || 3));
    const code = Number(payload.amount) < 0 ? 116 : 121;
    for (let index = 0; index < amount; index += 1) {
      await osa(`tell application "System Events" to key code ${code}`);
    }
    return { ok: true };
  }

  if (action === 'close') {
    await guard();
    const script = `
tell application "System Events"
  tell (first application process whose unix id is ${Number(payload.pid)})
    try
      perform action "AXPress" of (first button of window 1 whose subrole is "AXCloseButton")
    on error
      click button 1 of window 1
    end try
  end tell
end tell`;
    await osa(script);
    macWindowsCache = null;
    return { ok: true };
  }

  if (action === 'clipboard_get') {
    const { stdout } = await execFileAsync('pbpaste', [], { timeout: 10_000 });
    return { text: stdout };
  }

  if (action === 'clipboard_set') {
    await pipeInput('pbcopy', [], String(payload.text ?? ''));
    return { ok: true };
  }

  throw new Error(`macOS 暂不支持该动作：${action}`);
}

async function linux(
  action: string,
  payload: Record<string, unknown> = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<any> {
  const run = (command: string, args: string[], options: Record<string, unknown> = {}) =>
    execFileAsync(command, args, { ...options, env });
  const listWindows = async () => {
    const { stdout } = await run('wmctrl', ['-lp'], { timeout: 15_000 });
    const items = stdout
      .split(/\r?\n/)
      .map((line) => /^(0x[0-9a-f]+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/i.exec(line.trim()))
      .filter((match): match is RegExpExecArray => Boolean(match))
      .map((match) => ({
        id: match[1] ?? '',
        pid: Number(match[3]),
        title: match[5] ?? '',
      }));
    const withSelf = await Promise.all(
      items.map(async (item) => {
        let cmd = '';
        try {
          cmd = (await readFile(`/proc/${item.pid}/cmdline`, 'utf8')).replace(/\0/g, ' ').trim();
        } catch {
          /* 进程可能已退出 */
        }
        return {
          ...item,
          process: cmd.split(/\s+/)[0] ?? '',
          self: selfWindow(item.title) || /banana-gui|banana-cli|BananaCLI/i.test(cmd),
        };
      }),
    );
    return withSelf;
  };

  const guard = async (pid: number) => {
    const target = (await listWindows()).find((item) => item.pid === pid);
    if (!target) throw new Error('找不到窗口');
    if (target.self) throw new Error('禁止操作 BananaGUI 自身窗口');
    return target;
  };

  const focus = async () => {
    const target = await guard(Number(payload.pid));
    await run('wmctrl', ['-ia', target.id], { timeout: 15_000 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    return target;
  };

  if (action === 'windows') return listWindows();

  if (action === 'focus') {
    const target = await focus();
    return { ok: true, pid: target.pid, title: target.title };
  }

  if (action === 'ui') {
    throw new Error('Linux 没有统一的可访问性控件树，请先用 desktop_screenshot 截图，再用坐标点击。');
  }

  if (action === 'screenshot') {
    const path = String(payload.path);
    if (payload.pid) {
      const target = await guard(Number(payload.pid));
      await run('import', ['-window', target.id, path], { timeout: 20_000 });
    } else {
      await run('import', ['-window', 'root', path], { timeout: 20_000 });
    }
    return { ok: true, path };
  }

  if (action === 'click') {
    await focus();
    if (payload.name) throw new Error('Linux 不支持按控件名点击，请用截图后的 x/y 坐标。');
    await run(
      'xdotool',
      ['mousemove', String(payload.x), String(payload.y), 'click', payload.button === 'right' ? '3' : '1'],
      { timeout: 15_000 },
    );
    return { ok: true };
  }

  if (action === 'type') {
    if (payload.name) throw new Error('Linux 不支持按控件名输入，请先点击输入框再用坐标或无 name 输入。');
    await focus();
    await run('xdotool', ['type', '--delay', '12', '--clearmodifiers', '--', String(payload.text ?? '')], {
      timeout: 30_000,
    });
    if (payload.submit) await run('xdotool', ['key', 'Return'], { timeout: 10_000 });
    return { ok: true };
  }

  if (action === 'key' && payload.keys) {
    await focus();
    await run('xdotool', ['key', linuxKeys(String(payload.keys))], { timeout: 15_000 });
    return { ok: true };
  }

  if (action === 'scroll') {
    await focus();
    const amount = Math.min(20, Math.abs(Number(payload.amount) || 3));
    const button = Number(payload.amount) < 0 ? '4' : '5';
    for (let index = 0; index < amount; index += 1) {
      await run('xdotool', ['click', button], { timeout: 10_000 });
    }
    return { ok: true };
  }

  if (action === 'close') {
    const target = await guard(Number(payload.pid));
    await run('wmctrl', ['-ic', target.id], { timeout: 15_000 });
    return { ok: true };
  }

  if (action === 'launch' && payload.path) {
    const path = String(payload.path);
    const args = splitArgs(String(payload.args ?? ''));
    if (!args.length && (/^https?:/i.test(path) || /\.[a-z0-9]{2,6}$/i.test(path))) {
      const child = spawn('xdg-open', [path], { detached: true, stdio: 'ignore', env });
      child.unref();
      return { ok: true };
    }
    const child = spawn(path, args, { detached: true, stdio: 'ignore', env });
    child.unref();
    return { ok: true };
  }

  if (action === 'clipboard_get') {
    const readers: Array<[string, string[]]> = [
      ['xclip', ['-selection', 'clipboard', '-o']],
      ['xsel', ['--clipboard', '--output']],
    ];
    for (const [command, args] of readers) {
      try {
        const { stdout } = await run(command, args, { timeout: 10_000 });
        return { text: stdout };
      } catch {
        /* try next */
      }
    }
    throw new Error('需要先安装 xclip 或 xsel 才能读写剪贴板');
  }

  if (action === 'clipboard_set') {
    for (const [command, args] of [
      ['xclip', ['-selection', 'clipboard']],
      ['xsel', ['--clipboard', '--input']],
    ] as const) {
      try {
        await pipeInput(command, [...args], String(payload.text ?? ''), env);
        return { ok: true };
      } catch {
        /* try next */
      }
    }
    throw new Error('需要先安装 xclip 或 xsel 才能读写剪贴板');
  }

  throw new Error(`Linux 暂不支持该动作：${action}`);
}

async function desktop(action: string, payload: Record<string, unknown> = {}): Promise<any> {
  if (process.platform === 'win32' && desktopIsolationEnabled()) {
    // 默认把窗口和应用放进独立桌面，用户当前桌面不会弹窗、抢焦点。
    return runHiddenDesktop(action, payload);
  }
  if (process.platform === 'linux' && desktopIsolationEnabled()) {
    const env = await linuxIsolationEnv();
    return linux(action, payload, env);
  }
  if (process.platform === 'win32') {
    const next =
      action === 'key' && typeof payload.keys === 'string'
        ? { ...payload, keys: windowsKeys(payload.keys) }
        : payload;
    return win(action, next);
  }
  if (process.platform === 'darwin') return mac(action, payload);
  return linux(action, payload);
}

async function capture(payload: Record<string, unknown>): Promise<ToolResult> {
  const dir = join(bananaHome(), 'screenshots');
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${Date.now()}.png`);
  const info = await desktop('screenshot', { ...payload, path: tmp });
  const buffer = await readFile(tmp);
  await unlink(tmp).catch(() => {});
  const file = await saveScreenshot(buffer, { prefix: payload.pid ? 'desktop-window' : 'desktop' });
  return ok(`截图已保存：${file}\n${JSON.stringify(info)}`);
}

const desktopWindows: Tool = {
  name: 'desktop_windows',
  description: '列出当前系统的可见窗口（pid / 进程 / 标题 / self）。self=true 的是 BananaGUI 自身窗口，禁止操作。桌面自动化前先调用。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  approval: 'desktop',
  async run() {
    try {
      return ok(JSON.stringify(await desktop('windows'), null, 2));
    } catch (error) {
      return fail(`无法列出窗口：${(error as Error).message}`);
    }
  },
};

const desktopUi: Tool = {
  name: 'desktop_ui',
  description: '读取指定窗口的可访问性控件（名称/类型/坐标，最多 300 个）。用于按名称点击和输入。',
  parameters: {
    type: 'object',
    properties: { pid: { type: 'number' } },
    required: ['pid'],
    additionalProperties: false,
  },
  approval: 'desktop',
  async run(input) {
    try {
      return ok(JSON.stringify(await desktop('ui', { pid: input.pid }), null, 2));
    } catch (error) {
      return fail(`读取控件失败：${(error as Error).message}`);
    }
  },
};

const desktopScreenshot: Tool = {
  name: 'desktop_screenshot',
  description: '截取全屏或指定 pid 的窗口，自动占用截图配额（默认最近 20 张 / 100MB）。独立桌面模式下未指定 pid 时截取当前窗口。',
  parameters: {
    type: 'object',
    properties: { pid: { type: 'number' } },
    additionalProperties: false,
  },
  approval: 'desktop',
  async run(input) {
    try {
      return await capture({ pid: input.pid });
    } catch (error) {
      return fail(`截图失败：${(error as Error).message}`);
    }
  },
};

const desktopFocus: Tool = {
  name: 'desktop_focus',
  description: '把指定 pid 的窗口切到前台。',
  parameters: {
    type: 'object',
    properties: { pid: { type: 'number' } },
    required: ['pid'],
    additionalProperties: false,
  },
  approval: 'desktop',
  async run(input) {
    try {
      return ok(JSON.stringify(await desktop('focus', { pid: input.pid })));
    } catch (error) {
      return fail(`切换窗口失败：${(error as Error).message}`);
    }
  },
};

const desktopClick: Tool = {
  name: 'desktop_click',
  description: '点击指定窗口的元素。优先按控件 name，找不到再按屏幕坐标 x/y。',
  parameters: {
    type: 'object',
    properties: {
      pid: { type: 'number' },
      name: { type: 'string' },
      x: { type: 'number' },
      y: { type: 'number' },
      button: { type: 'string', enum: ['left', 'right'] },
    },
    required: ['pid'],
    additionalProperties: false,
  },
  approval: 'desktop',
  async run(input) {
    if (!input.name && (typeof input.x !== 'number' || typeof input.y !== 'number')) {
      return fail('需要 name，或 x/y 坐标。');
    }
    try {
      return ok(JSON.stringify(await desktop('click', input)));
    } catch (error) {
      return fail(`点击失败：${(error as Error).message}`);
    }
  },
};

const desktopType: Tool = {
  name: 'desktop_type',
  description: '向指定窗口输入文本，可按控件 name 定位，或直接发给当前焦点。',
  parameters: {
    type: 'object',
    properties: {
      pid: { type: 'number' },
      name: { type: 'string' },
      text: { type: 'string' },
      submit: { type: 'boolean' },
    },
    required: ['pid', 'text'],
    additionalProperties: false,
  },
  approval: 'desktop',
  async run(input) {
    try {
      return ok(JSON.stringify(await desktop('type', input)));
    } catch (error) {
      return fail(`输入失败：${(error as Error).message}`);
    }
  },
};

const desktopKey: Tool = {
  name: 'desktop_key',
  description: '向指定窗口发送组合键。推荐 ctrl+c、alt+f4、enter、esc、tab 这种写法；Windows 也兼容 SendKeys 语法（^c、%{F4}）。',
  parameters: {
    type: 'object',
    properties: { pid: { type: 'number' }, keys: { type: 'string' } },
    required: ['pid', 'keys'],
    additionalProperties: false,
  },
  approval: 'desktop',
  async run(input) {
    try {
      return ok(JSON.stringify(await desktop('key', input)));
    } catch (error) {
      return fail(`按键失败：${(error as Error).message}`);
    }
  },
};

const desktopScroll: Tool = {
  name: 'desktop_scroll',
  description: '在指定窗口滚动。amount 为滚动次数，正数向下，负数向上。',
  parameters: {
    type: 'object',
    properties: { pid: { type: 'number' }, amount: { type: 'number' } },
    required: ['pid'],
    additionalProperties: false,
  },
  approval: 'desktop',
  async run(input) {
    try {
      return ok(JSON.stringify(await desktop('scroll', input)));
    } catch (error) {
      return fail(`滚动失败：${(error as Error).message}`);
    }
  },
};

const desktopLaunch: Tool = {
  name: 'desktop_launch',
  description: '启动一个应用或文件。危险操作，需要确认。启动后用 desktop_windows 查 pid，不要再用 shell 重复启动。',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' }, args: { type: 'string' } },
    required: ['path'],
    additionalProperties: false,
  },
  approval: 'control',
  async run(input) {
    try {
      return ok(JSON.stringify(await desktop('launch', input)));
    } catch (error) {
      return fail(`启动失败：${(error as Error).message}`);
    }
  },
};

const desktopClose: Tool = {
  name: 'desktop_close',
  description: '关闭指定窗口。危险操作，需要确认。不会关闭 BananaGUI 自身窗口。',
  parameters: {
    type: 'object',
    properties: { pid: { type: 'number' } },
    required: ['pid'],
    additionalProperties: false,
  },
  approval: 'control',
  async run(input) {
    try {
      return ok(JSON.stringify(await desktop('close', input)));
    } catch (error) {
      return fail(`关闭失败：${(error as Error).message}`);
    }
  },
};

const desktopClipboard: Tool = {
  name: 'desktop_clipboard',
  description: '读取或写入剪贴板。默认禁止，需要在权限里显式开启。',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['get', 'set'] },
      text: { type: 'string' },
    },
    required: ['action'],
    additionalProperties: false,
  },
  approval: 'clipboard',
  async run(input) {
    try {
      const result = await desktop(input.action === 'get' ? 'clipboard_get' : 'clipboard_set', input);
      return ok(JSON.stringify(result));
    } catch (error) {
      return fail(`剪贴板操作失败：${(error as Error).message}`);
    }
  },
};

export const desktopTools: Tool[] = [
  desktopWindows,
  desktopUi,
  desktopScreenshot,
  desktopFocus,
  desktopClick,
  desktopType,
  desktopKey,
  desktopScroll,
  desktopLaunch,
  desktopClose,
  desktopClipboard,
];
