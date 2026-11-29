import { execFile, spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { bananaHome } from '../config/config.ts';
import { fail, ok, type Tool, type ToolResult } from './types.ts';
import { saveScreenshot } from './screenshots.ts';

const execFileAsync = promisify(execFile);

const WINDOWS_PS = String.raw`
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
function Out-Json($value) { Write-Output ($value | ConvertTo-Json -Compress -Depth 6) }
function Get-Target {
  if (-not $payload.pid) { throw "缺少 pid" }
  $pidValue = [int]$payload.pid
  if ($env:BANANA_SELF_PID -and $pidValue -eq [int]$env:BANANA_SELF_PID) { throw "禁止操作 BananaGUI 自身" }
  $p = Get-Process -Id $pidValue -ErrorAction Stop
  $info = Get-CimInstance Win32_Process -Filter "ProcessId=$pidValue" -ErrorAction SilentlyContinue
  $cmd = [string]$info.CommandLine
  $exe = [string]$p.Path
  if ($p.MainWindowTitle -match 'Banana' -or $cmd -match 'BananaCLI[\\/]gui|banana-gui' -or $exe -match 'banana-gui') {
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
function Find-Name($p, $name) {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, [string]$name)
  $el = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
  if (-not $el) { throw "找不到控件: $name" }
  return $el
}
switch ($action) {
  'windows' {
    $list = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object {
      [pscustomobject]@{ pid=$_.Id; process=$_.ProcessName; title=$_.MainWindowTitle }
    }
    Out-Json $list
  }
  'focus' { $p = Get-Target; Focus-Target $p; Out-Json @{ ok=$true; pid=$p.Id; title=$p.MainWindowTitle } }
  'close' { $p = Get-Target; $ok = $p.CloseMainWindow(); Start-Sleep -Milliseconds 500; if ($ok) { Out-Json @{ ok=$true } } else { throw "关闭失败" } }
  'launch' {
    if (-not $payload.path) { throw "缺少 path" }
    $args = if ($payload.args) { [string]$payload.args } else { "" }
    Start-Process -FilePath ([string]$payload.path) -ArgumentList $args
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
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $items = @()
    foreach ($el in $all) {
      if ($items.Count -ge 300) { break }
      $name = $el.Current.Name
      if (-not $name) { continue }
      $r = $el.Current.BoundingRectangle
      $items += [pscustomobject]@{ name=$name; type=$el.Current.ControlType.ProgrammaticName; enabled=$el.Current.IsEnabled; x=[int]$r.X; y=[int]$r.Y; w=[int]$r.Width; h=[int]$r.Height }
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
      $escaped = [regex]::Replace($text, '([+^%~(){}\[\]])', '{$1}')
      [System.Windows.Forms.SendKeys]::SendWait($escaped)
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

async function mac(action: string, payload: Record<string, unknown> = {}): Promise<any> {
  const osa = (script: string) =>
    execFileAsync('osascript', ['-e', script], { timeout: 20_000 }).then((r) => r.stdout.trim());
  if (action === 'windows') {
    const out = await osa(
      'tell application "System Events" to get {name, unix id} of every process whose background only is false',
    );
    return out;
  }
  if (action === 'focus' && payload.pid) {
    await osa(`tell application "System Events" to set frontmost of (first process whose unix id is ${Number(payload.pid)}) to true`);
    return { ok: true };
  }
  if (action === 'screenshot') {
    const path = String(payload.path);
    const args = payload.pid ? ['-l', String(payload.pid), path] : [path];
    await execFileAsync('screencapture', args, { timeout: 20_000 });
    return { ok: true, path };
  }
  if (action === 'launch' && payload.path) {
    await execFileAsync('open', [String(payload.path)], { timeout: 20_000 });
    return { ok: true };
  }
  if (action === 'key' && payload.keys) {
    await osa(`tell application "System Events" to key code ${Number(payload.keys)}`);
    return { ok: true };
  }
  throw new Error(`macOS 暂不支持该动作：${action}`);
}

async function linux(action: string, payload: Record<string, unknown> = {}): Promise<any> {
  if (action === 'windows') {
    const { stdout } = await execFileAsync('wmctrl', ['-lp'], { timeout: 15_000 });
    return stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => {
        const [id, , pid, ...rest] = line.split(/\s+/);
        return { id, pid: Number(pid), title: rest.join(' ') };
      });
  }
  if (action === 'focus' && payload.pid) {
    const { stdout } = await execFileAsync('wmctrl', ['-lp'], { timeout: 15_000 });
    const line = stdout.split(/\r?\n/).find((item) => item.split(/\s+/)[2] === String(payload.pid));
    if (!line) throw new Error('找不到窗口');
    await execFileAsync('wmctrl', ['-ia', line.split(/\s+/)[0] ?? ''], { timeout: 15_000 });
    return { ok: true };
  }
  if (action === 'screenshot') {
    const path = String(payload.path);
    await execFileAsync('import', ['-window', 'root', path], { timeout: 20_000 });
    return { ok: true, path };
  }
  if (action === 'click') {
    await execFileAsync('xdotool', ['mousemove', String(payload.x), String(payload.y), 'click', payload.button === 'right' ? '3' : '1'], { timeout: 15_000 });
    return { ok: true };
  }
  if (action === 'type') {
    await execFileAsync('xdotool', ['type', '--clearmodifiers', String(payload.text)], { timeout: 20_000 });
    return { ok: true };
  }
  if (action === 'key') {
    await execFileAsync('xdotool', ['key', String(payload.keys)], { timeout: 15_000 });
    return { ok: true };
  }
  if (action === 'launch' && payload.path) {
    const child = spawn(String(payload.path), [], { detached: true, stdio: 'ignore' });
    child.unref();
    return { ok: true };
  }
  throw new Error(`Linux 暂不支持该动作：${action}`);
}

async function desktop(action: string, payload: Record<string, unknown> = {}): Promise<any> {
  if (process.platform === 'win32') return win(action, payload);
  if (process.platform === 'darwin') return mac(action, payload);
  return linux(action, payload);
}

async function capture(payload: Record<string, unknown>): Promise<ToolResult> {
  const dir = join(bananaHome(), 'screenshots');
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${Date.now()}.png`);
  const info = await desktop('screenshot', { ...payload, path: tmp });
  const { readFile } = await import('node:fs/promises');
  const buffer = await readFile(tmp);
  await import('node:fs/promises').then((fs) => fs.unlink(tmp).catch(() => {}));
  const file = await saveScreenshot(buffer, { prefix: payload.pid ? 'desktop-window' : 'desktop' });
  return ok(`截图已保存：${file}\n${JSON.stringify(info)}`);
}

const desktopWindows: Tool = {
  name: 'desktop_windows',
  description: '列出当前系统的可见窗口（pid / 进程 / 标题）。桌面自动化前先调用。',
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
  description: '截取全屏或指定 pid 的窗口，自动占用截图配额（默认最近 20 张 / 100MB）。',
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
  description: '向指定窗口发送组合键。SendKeys 语法，例如 ^c、%{F4}、{ENTER}。',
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
  description: '关闭指定窗口。危险操作，需要确认。',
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
