import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, parse, resolve, sep } from 'node:path';

export interface DirEntry {
  name: string;
  path: string;
}

export interface DirListing {
  /** null 表示正在列出盘符/根目录。 */
  path: string | null;
  parent: string | null;
  dirs: DirEntry[];
}

function roots(): DirEntry[] {
  if (process.platform !== 'win32') return [{ name: '/', path: sep }];
  const drives: DirEntry[] = [];
  for (let code = 65; code <= 90; code += 1) {
    const letter = String.fromCharCode(code);
    const path = `${letter}:\\`;
    if (existsSync(path)) drives.push({ name: path, path });
  }
  return drives;
}

/** 列出目录（只读）。path 为空时返回盘符/根目录。 */
export function listDirectories(input?: string): DirListing {
  if (!input || !input.trim()) return { path: null, parent: null, dirs: roots() };
  const target = resolve(input);
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new Error(`目录不存在：${target}`);
  }
  const dirs: DirEntry[] = [];
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('$')) continue;
    dirs.push({ name: entry.name, path: resolve(target, entry.name) });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const root = parse(target).root;
  return {
    path: target,
    parent: target === root ? null : dirname(target),
    dirs,
  };
}
