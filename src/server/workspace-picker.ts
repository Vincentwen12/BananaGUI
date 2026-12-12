import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export interface PickResult {
  path: string | null;
  /** false 表示系统没有可用的图形选择器，调用方可以退化成手输。 */
  supported: boolean;
  error?: string;
}

function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code;
  return code === 'ENOENT' || code === 127;
}

/**
 * 调系统原生目录选择器。取消返回 { path: null, supported: true }。
 * 浏览器模式下也走这里，避免让用户手输绝对路径。
 */
export async function pickDirectory(): Promise<PickResult> {
  if (process.platform === 'win32') {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
      "$d.Description = '选择 Banana 工作区'",
      '$d.ShowNewFolderButton = $true',
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }',
    ].join('; ');
    try {
      const { stdout } = await exec('powershell.exe', ['-NoProfile', '-STA', '-Command', script], {
        timeout: 180_000,
        windowsHide: true,
      });
      return { path: stdout.trim() || null, supported: true };
    } catch (error) {
      return { path: null, supported: !isMissing(error), error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await exec(
        'osascript',
        ['-e', 'POSIX path of (choose folder with prompt "选择 Banana 工作区")'],
        { timeout: 180_000 },
      );
      return { path: stdout.trim() || null, supported: true };
    } catch (error) {
      const message = String((error as { stderr?: string }).stderr ?? error);
      return { path: null, supported: !isMissing(error) || /User canceled|-128/.test(message) };
    }
  }
  try {
    const { stdout } = await exec('zenity', ['--file-selection', '--directory', '--title=选择 Banana 工作区'], {
      timeout: 180_000,
    });
    return { path: stdout.trim() || null, supported: true };
  } catch (error) {
    if (!isMissing(error)) return { path: null, supported: true };
  }
  try {
    const { stdout } = await exec('kdialog', ['--getexistingdirectory', '.', '--title', '选择 Banana 工作区'], {
      timeout: 180_000,
    });
    return { path: stdout.trim() || null, supported: true };
  } catch (error) {
    return { path: null, supported: !isMissing(error), error: error instanceof Error ? error.message : String(error) };
  }
}
