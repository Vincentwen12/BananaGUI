import { readdir, stat, unlink, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bananaHome } from '../config/config.ts';

const DIR = () => join(bananaHome(), 'screenshots');
const MAX_FILES = Math.max(5, Number(process.env['BANANA_SCREENSHOT_KEEP']) || 20);
const MAX_BYTES = Math.max(10, Number(process.env['BANANA_SCREENSHOT_MAX_MB']) || 100) * 1024 * 1024;

/** 截图只保留最近 N 张，总大小不超过配额；超出的从最旧开始删。 */
export async function pruneScreenshots(): Promise<void> {
  const dir = DIR();
  let files: Array<{ path: string; mtime: number; size: number }> = [];
  try {
    const names = await readdir(dir);
    files = await Promise.all(
      names
        .filter((name) => name.endsWith('.png') || name.endsWith('.jpg') || name.endsWith('.webp'))
        .map(async (name) => {
          const path = join(dir, name);
          const info = await stat(path);
          return { path, mtime: info.mtimeMs, size: info.size };
        }),
    );
  } catch {
    return;
  }
  files.sort((a, b) => b.mtime - a.mtime);
  let total = 0;
  const remove: string[] = [];
  files.forEach((file, index) => {
    total += file.size;
    if (index >= MAX_FILES || total > MAX_BYTES) remove.push(file.path);
  });
  await Promise.all(remove.map((path) => unlink(path).catch(() => {})));
}

export async function saveScreenshot(
  data: Buffer | string,
  options: { ext?: 'png' | 'jpg' | 'webp'; prefix?: string } = {},
): Promise<string> {
  const dir = DIR();
  await mkdir(dir, { recursive: true });
  const ext = options.ext ?? 'png';
  const name = `${options.prefix ?? 'shot'}-${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`;
  const path = join(dir, name);
  await writeFile(path, data);
  await pruneScreenshots();
  return path;
}
