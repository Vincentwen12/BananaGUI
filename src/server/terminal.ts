import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { WebSocket } from 'ws';
import type { GuiState } from './state.ts';

interface ShellSpec {
  file: string;
  args: string[];
  newline: string;
  env?: Record<string, string>;
  /** 需要服务端自己补提示符（兼容模式没有 PTY）。 */
  prompt?: 'ps' | 'posix';
}

function gitBashPath(): string {
  const candidates = [
    process.env['BASH_PATH'],
    join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
    join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
    join(process.env['LOCALAPPDATA'] ?? '', 'Programs', 'Git', 'bin', 'bash.exe'),
  ].filter((item): item is string => Boolean(item));
  const direct = candidates.find((item) => existsSync(item));
  if (direct) return direct;
  // Git 可能装在非系统盘：从 `where git` 反推 Git 根目录。
  try {
    const found = execFileSync('where.exe', ['git'], { encoding: 'utf8', windowsHide: true })
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean);
    for (const item of found) {
      const candidate = join(dirname(dirname(item)), 'bin', 'bash.exe');
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    /* 没有 git */
  }
  return 'bash.exe';
}

export interface ShellOption {
  id: string;
  label: string;
}

/** 终端里可切换的 shell，按系统给出真实存在的名字。 */
export function shellOptions(): ShellOption[] {
  if (process.platform === 'win32') {
    return [
      { id: 'cmd', label: '命令提示符 (CMD)' },
      { id: 'powershell', label: 'Windows PowerShell 5' },
      { id: 'pwsh', label: 'PowerShell 7' },
      { id: 'wsl', label: 'WSL' },
      { id: 'bash', label: 'Git Bash' },
    ];
  }
  if (process.platform === 'darwin') {
    return [
      { id: 'zsh', label: 'zsh' },
      { id: 'bash', label: 'bash' },
      { id: 'fish', label: 'fish' },
      { id: 'sh', label: 'sh' },
      { id: 'pwsh', label: 'PowerShell 7' },
    ];
  }
  return [
    { id: 'bash', label: 'bash' },
    { id: 'zsh', label: 'zsh' },
    { id: 'fish', label: 'fish' },
    { id: 'sh', label: 'sh' },
    { id: 'pwsh', label: 'PowerShell 7' },
  ];
}

/** 默认 shell：优先使用系统登录 shell，找得到才用。 */
export function defaultShellId(): string {
  const options = shellOptions();
  const login = (process.env['SHELL'] ?? '').split('/').pop()?.toLowerCase() ?? '';
  if (login && options.some((item) => item.id === login)) return login;
  return options[0]?.id ?? 'sh';
}

function shellCommand(shell?: string): ShellSpec {
  const id = (shell ?? '').toLowerCase();
  const unixLine =
    process.platform !== 'win32' || id === 'wsl' || id === 'bash' || id === 'zsh' || id === 'fish' || id === 'sh';
  const newline = unixLine ? '\n' : '\r\n';
  if (process.platform === 'win32') {
    if (id === 'powershell') {
      return { file: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '-'], newline, prompt: 'ps' };
    }
    if (id === 'pwsh') {
      return { file: 'pwsh.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '-'], newline, prompt: 'ps' };
    }
    if (id === 'wsl') return { file: 'wsl.exe', args: ['bash'], newline, env: { WSL_UTF8: '1' }, prompt: 'posix' };
    if (id === 'bash') return { file: gitBashPath(), args: [], newline, prompt: 'posix' };
    return { file: process.env['COMSPEC'] || 'cmd.exe', args: ['/Q', '/K', 'chcp 65001>nul'], newline: '\r\n' };
  }
  if (id === 'pwsh') {
    return { file: 'pwsh', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '-'], newline, prompt: 'ps' };
  }
  if (id === 'bash') return { file: '/bin/bash', args: [], newline, prompt: 'posix' };
  if (id === 'zsh') return { file: '/bin/zsh', args: [], newline, prompt: 'posix' };
  if (id === 'fish') return { file: 'fish', args: [], newline, prompt: 'posix' };
  if (id === 'sh') return { file: '/bin/sh', args: [], newline, prompt: 'posix' };
  return { file: process.env['SHELL'] || '/bin/sh', args: [], newline, prompt: 'posix' };
}

/**
 * GUI 终端使用兼容模式：普通子进程 + stdin/stdout。
 * 不依赖原生 PTY，避免 Windows conpty 加载失败时把整个服务进程带崩。
 * 交互能力足够跑命令、看输出；需要完整 PTY 时可在后续版本加开关。
 */
export async function attachTerminal(
  ws: WebSocket,
  state: GuiState,
  shellId?: string,
  cols?: number,
  rows?: number,
): Promise<void> {
  const send = (event: Record<string, unknown>): void => {
    if (ws.readyState === 1) ws.send(JSON.stringify(event));
  };
  const shell = shellCommand(shellId);
  let child: ChildProcessWithoutNullStreams | null = null;
  let closed = false;

  try {
    child = spawn(shell.file, shell.args, {
      cwd: state.config.workspace,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        NO_COLOR: '1',
        ...(cols && rows ? { COLUMNS: String(cols), LINES: String(rows) } : {}),
        ...(shell.env ?? {}),
      },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    send({
      type: 'error',
      message: `终端不可用：${error instanceof Error ? error.message : String(error)}`,
    });
    ws.close();
    return;
  }

  const processRef = child;
  const promptMode = shell.prompt;
  const psMode = promptMode === 'ps';
  const marker = `__BANANA_PROMPT_${Math.random().toString(36).slice(2)}__`;
  let lineBuffer = '';
  let atLineStart = true;
  let wroteOutput = false;
  const writeOut = (text: string): void => {
    if (!text) return;
    send({ type: 'output', data: text });
    atLineStart = text.endsWith('\n');
  };
  // 非交互 shell 不会自己打印提示符；每条命令后追加一条哨兵，用 $PWD 还原提示符。
  const emitPrompt = (text: string): void => {
    lineBuffer += text;
    let index = lineBuffer.indexOf('\n');
    while (index >= 0) {
      let line = lineBuffer.slice(0, index);
      lineBuffer = lineBuffer.slice(index + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line.startsWith(marker)) {
        const path = line.slice(marker.length).trim() || '.';
        const prefix = psMode ? `PS ${path}` : path === 'WSL' ? 'WSL' : path;
        writeOut(`${atLineStart ? '' : '\r\n'}\x1b[2m${prefix}>\x1b[0m `);
      } else {
        writeOut(`${line}\r\n`);
      }
      index = lineBuffer.indexOf('\n');
    }
    // 可能是被拆开的哨兵前缀，先留在缓冲区；其余内容立即输出。
    if (lineBuffer && !marker.startsWith(lineBuffer)) {
      writeOut(lineBuffer);
      lineBuffer = '';
    }
  };
  processRef.stdout.on('data', (chunk: Buffer) => {
    wroteOutput = true;
    const text = chunk.toString('utf8');
    if (promptMode) emitPrompt(text);
    else writeOut(text);
  });
  processRef.stderr.on('data', (chunk: Buffer) => {
    wroteOutput = true;
    const text = chunk.toString('utf8');
    if (promptMode) emitPrompt(text);
    else writeOut(text);
  });
  processRef.on('error', (error) => {
    send({ type: 'error', message: `终端进程错误：${error.message}` });
  });
  processRef.on('close', (code) => {
    send({ type: 'exit', code: code ?? 0 });
    if (!closed) ws.close();
  });

  send({
    type: 'ready',
    shell: `${shell.file} ${shell.args.join(' ')}`.trim(),
    cwd: state.config.workspace,
    mode: 'compat',
  });
  send({ type: 'intro' });

  // 没有 PTY 时 shell 不会做行编辑：这里自己缓存一行，处理退格和粘贴。
  let line = '';
  const promptMarker = (): string =>
    psMode
      ? `Write-Output "${marker}$($PWD.Path)"${shell.newline}`
      : `printf '%s%s\\n' '${marker}' "$PWD"${shell.newline}`;
  const sendLine = (): void => {
    try {
      processRef.stdin.write(`${line}${shell.newline}`);
      if (promptMode) processRef.stdin.write(promptMarker());
    } catch {
      send({ type: 'error', message: '终端输入通道已关闭。' });
      return;
    }
    writeOut('\r\n');
    line = '';
  };
  if (promptMode) {
    // shell 启动需要时间，先立刻给出提示符，避免用户打字时提示符才姗姗来迟。
    let initial = state.config.workspace;
    if (shell.file === 'wsl.exe') initial = 'WSL';
    else if (psMode) initial = `PS ${state.config.workspace}`;
    else if (/bash\.exe$/i.test(shell.file) && /^[A-Za-z]:\\/.test(initial)) {
      // Git Bash 的 $PWD 是 /d/... 形式，初始提示符保持一致。
      initial = `/${initial[0]!.toLowerCase()}${initial.slice(2).replace(/\\/g, '/')}`;
    }
    writeOut(`\x1b[2m${initial}>\x1b[0m `);
  }

  ws.on('message', (raw) => {
    let message: { type?: string; data?: unknown };
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (message.type === 'input' && typeof message.data === 'string') {
      const data = message.data;
      // 方向键、功能键这类转义序列在无 PTY 模式里没有意义，直接忽略。
      if (data.startsWith('\x1b')) return;
      for (const char of data.replace(/\r\n/g, '\n')) {
        if (char === '\n' || char === '\r') {
          sendLine();
          continue;
        }
        if (char === '\u0003') {
          line = '';
          writeOut('^C\r\n');
          continue;
        }
        if (char === '\u007f' || char === '\b') {
          if (line) {
            const last = line.slice(-1);
            line = line.slice(0, -1);
            // 中文/emoji 在终端里占两格，退格要擦两次。
            const wide = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u.test(last);
            writeOut(wide ? '\b \b\b \b' : '\b \b');
          }
          continue;
        }
        if (char === '\t') continue;
        if (char < ' ') continue;
        line += char;
        writeOut(char);
      }
    } else if (message.type === 'resize') {
      // 兼容模式没有 PTY，无法把新尺寸传给已启动的进程；客户端仍会自行换行。
    } else if (message.type === 'ping') {
      send({ type: 'pong' });
    }
  });

  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    try {
      processRef.kill();
    } catch {
      // 已退出
    }
  };
  ws.on('close', cleanup);
  ws.on('error', cleanup);

  // 如果子进程立刻退出，给出明确提示而不是留空白。
  setTimeout(() => {
    if (!wroteOutput && !closed && processRef.exitCode !== null) {
      send({ type: 'notice', message: '终端进程很快退出，可能是当前环境不允许启动 shell。' });
    }
  }, 800);
}
