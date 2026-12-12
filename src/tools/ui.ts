/// <reference lib="dom" />
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { auditPaths, formatViolations, type UiViolation } from '../util/ui-audit.ts';
import { saveScreenshot } from './screenshots.ts';
import { resolvePath } from './fs.ts';
import { automationPage } from './browser.ts';
import { type Tool, type ToolContext, type ToolResult, ok, toolError } from './types.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

interface StaticSite {
  url: string;
  page: string;
  close: () => Promise<void>;
}

function findIndexHtml(dir: string): string | null {
  const index = join(dir, 'index.html');
  if (existsSync(index)) return index;
  try {
    const first = readdirSync(dir).find((name) => /\.html?$/i.test(name));
    return first ? join(dir, first) : null;
  } catch {
    return null;
  }
}

/** 起一个只读静态服务器，让相对路径和 ES module 正常工作。 */
function serveStatic(root: string, page: string, entry: string): Promise<StaticSite> {
  return new Promise((resolveSite, reject) => {
    const server = createServer((request, response) => {
      try {
        const pathname = decodeURIComponent((request.url ?? '/').split('?')[0] ?? '/');
        const target = resolve(root, `.${pathname}`);
        if (target !== root && !target.startsWith(root + sep)) {
          response.statusCode = 403;
          response.end('forbidden');
          return;
        }
        const file = statSync(target).isDirectory() ? join(target, 'index.html') : target;
        const body = readFileSync(file);
        response.setHeader('content-type', MIME[extname(file).toLowerCase()] ?? 'application/octet-stream');
        response.end(body);
      } catch {
        response.statusCode = 404;
        response.end('not found');
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolveSite({
        url: `http://127.0.0.1:${port}${encodeURI(entry)}`,
        page,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

interface RuntimeIssue {
  rule: string;
  severity: 'fail' | 'warn';
  message: string;
}

interface ViewportReport {
  width: number;
  issues: RuntimeIssue[];
}

const CHECK_SCRIPT = () => {
  const issues: Array<{ rule: string; severity: 'fail' | 'warn'; message: string }> = [];
  const add = (rule: string, severity: 'fail' | 'warn', message: string) => {
    if (!issues.some((item) => item.rule === rule && item.message === message)) issues.push({ rule, severity, message });
  };
  const describe = (el: Element): string => {
    const tag = el.tagName.toLowerCase();
    const cls = (el.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
    const id = el.id ? `#${el.id}` : '';
    return `${tag}${id}${cls ? `.${cls}` : ''}`;
  };
  const rect = (el: Element) => el.getBoundingClientRect();

  if (document.documentElement.scrollWidth > window.innerWidth + 1) {
    const offenders = Array.from(document.querySelectorAll('body *'))
      .filter((el) => rect(el).right > window.innerWidth + 1)
      .slice(0, 6)
      .map(describe);
    add(
      'overflow-x',
      'fail',
      `页面横向溢出 ${document.documentElement.scrollWidth - window.innerWidth}px${offenders.length ? `：${offenders.join(', ')}` : ''}`,
    );
  }

  const overflowing: string[] = [];
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    const node = el as HTMLElement;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || !node.textContent?.trim()) continue;
    if (!['visible', 'clip'].includes(style.overflowX) && style.overflowX !== '') continue;
    if (node.scrollWidth > node.clientWidth + 2 && node.clientWidth > 0 && style.whiteSpace !== 'normal') {
      overflowing.push(describe(node));
    }
    if (overflowing.length >= 5) break;
  }
  if (overflowing.length) add('text-overflow', 'fail', `文本撑破容器：${overflowing.join(', ')}`);

  const parse = (color: string): [number, number, number, number] | null => {
    const match = /rgba?\(([^)]+)\)/i.exec(color);
    if (!match) return null;
    const parts = match[1]!.split(',').map((part) => Number.parseFloat(part));
    if (parts.length < 3) return null;
    return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
  };
  const lum = ([r, g, b]: [number, number, number, number]): number => {
    const channel = (value: number) => {
      const v = value / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const background = (el: Element): [number, number, number, number] | null => {
    let node: Element | null = el;
    while (node) {
      const color = parse(getComputedStyle(node).backgroundColor);
      if (color && color[3] > 0.5) return color;
      node = node.parentElement;
    }
    return [255, 255, 255, 1];
  };
  const lowContrast: string[] = [];
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    const node = el as HTMLElement;
    if (!node.textContent?.trim() || node.children.length > 0) continue;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 0.5) continue;
    const size = Number.parseFloat(style.fontSize);
    const bold = Number(style.fontWeight) >= 600;
    if (size >= 24 || (bold && size >= 18.66)) continue;
    const fg = parse(style.color);
    const bg = background(node);
    if (!fg || !bg) continue;
    const light = Math.max(lum(fg), lum(bg));
    const dark = Math.min(lum(fg), lum(bg));
    const ratio = (light + 0.05) / (dark + 0.05);
    if (ratio < 4.5) {
      lowContrast.push(`${describe(node)} ${ratio.toFixed(1)}:1`);
      if (lowContrast.length >= 5) break;
    }
  }
  if (lowContrast.length) add('contrast', 'fail', `文字对比度不足：${lowContrast.join(', ')}`);

  const small: string[] = [];
  for (const el of Array.from(document.querySelectorAll('a[href], button, input, select, textarea, [role="button"]'))) {
    const box = rect(el);
    if (box.width <= 0 || box.height <= 0) continue;
    if (box.width < 28 || box.height < 28) {
      small.push(`${describe(el)} ${Math.round(box.width)}x${Math.round(box.height)}`);
      if (small.length >= 5) break;
    }
  }
  if (small.length) add('tap-target', 'warn', `可点击区域过小（建议 ≥ 28px）：${small.join(', ')}`);

  return issues;
};

function formatRuntime(issues: UiViolation[]): string {
  if (!issues.length) return '运行时检查通过：没有溢出、对比度、可点区域或报错。';
  return issues
    .map((item) => `${item.severity === 'fail' ? 'x' : '!'} [${item.rule}] ${item.message}`)
    .join('\n');
}

export const uiCheckTool: Tool = {
  name: 'ui_check',
  description:
    '用真实浏览器渲染页面，检查横向溢出、文本撑破、文字对比度、可点区域、控制台报错和资源 404，并保存桌面/手机截图。做完 HTML/CSS 页面后必须调用。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'HTML 文件或包含 index.html 的目录，默认工作区根目录' },
    },
    required: [],
    additionalProperties: false,
  },
  approval: 'never',
  async run(input, ctx: ToolContext): Promise<ToolResult> {
    let site: StaticSite | null = null;
    let detach = (): void => {};
    try {
      const target = resolvePath(String(input.path ?? '.'), ctx);
      if (!existsSync(target)) return toolError(new Error(`路径不存在：${target}`));
      const isDir = statSync(target).isDirectory();
      const page = isDir ? findIndexHtml(target) : target;
      if (!page) return toolError(new Error('目录里没有 index.html，请直接传 HTML 文件。'));
      if (!existsSync(page)) return toolError(new Error(`页面不存在：${page}`));
      const root = isDir ? target : dirname(page);
      const entry = isDir ? `/${relative(root, page).split(sep).join('/')}` : `/${basename(page)}`;
      site = await serveStatic(root, page, entry);

      let browserPage;
      try {
        browserPage = await automationPage();
      } catch (error) {
        return {
          ...ok(
            `浏览器不可用，已跳过运行时检查：${error instanceof Error ? error.message : String(error)}\n页面：${page}`,
            'ui_check 跳过（浏览器不可用）',
          ),
          meta: { uiCheckFiles: [page], uiCheckSkipped: true },
        };
      }

      const consoleIssues: RuntimeIssue[] = [];
      const onPageError = (error: Error): void => {
        consoleIssues.push({ rule: 'console', severity: 'fail', message: `脚本异常：${error.message.slice(0, 200)}` });
      };
      const onConsole = (message: { type: () => string; text: () => string }): void => {
        if (message.type() !== 'error') return;
        // 资源 404 交给 network 监听，避免重复报两遍
        if (/Failed to load resource/i.test(message.text())) return;
        consoleIssues.push({ rule: 'console', severity: 'fail', message: `控制台报错：${message.text().slice(0, 200)}` });
      };
      const onRequestFailed = (request: { url: () => string }): void => {
        if (/favicon\.ico$/i.test(request.url())) return;
        consoleIssues.push({ rule: 'network', severity: 'fail', message: `资源失败：${request.url().slice(0, 160)}` });
      };
      const onResponse = (response: { status: () => number; url: () => string }): void => {
        if (response.status() >= 400 && !/favicon\.ico$/i.test(response.url())) {
          consoleIssues.push({
            rule: 'network',
            severity: 'fail',
            message: `HTTP ${response.status()}：${response.url().slice(0, 160)}`,
          });
        }
      };
      browserPage.on('pageerror', onPageError);
      browserPage.on('console', onConsole);
      browserPage.on('requestfailed', onRequestFailed);
      browserPage.on('response', onResponse);
      detach = () => {
        browserPage.off('pageerror', onPageError);
        browserPage.off('console', onConsole);
        browserPage.off('requestfailed', onRequestFailed);
        browserPage.off('response', onResponse);
      };

      const reports: ViewportReport[] = [];
      const shots: string[] = [];
      for (const [width, height] of [
        [1440, 900],
        [390, 844],
      ] as const) {
        await browserPage.setViewportSize({ width, height });
        await browserPage.goto(site.url, { waitUntil: 'load', timeout: 30_000 });
        await browserPage.waitForTimeout(350);
        const found = (await browserPage.evaluate(CHECK_SCRIPT)) as RuntimeIssue[];
        reports.push({ width, issues: found });
        try {
          let buffer;
          try {
            buffer = await browserPage.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide', timeout: 10_000 });
          } catch {
            buffer = await browserPage.screenshot({ fullPage: false, animations: 'disabled', caret: 'hide', timeout: 8_000 });
          }
          shots.push(await saveScreenshot(buffer, { prefix: `ui-${width}` }));
        } catch (error) {
          consoleIssues.push({
            rule: 'screenshot',
            severity: 'warn',
            message: `截图失败：${error instanceof Error ? error.message.split('\n')[0]!.slice(0, 160) : String(error)}`,
          });
        }
      }

      const issues: UiViolation[] = [];
      for (const report of reports) {
        for (const item of report.issues) {
          issues.push({
            file: page,
            line: 0,
            rule: `${item.rule}@${report.width}`,
            severity: item.severity,
            message: `${report.width}px · ${item.message}`,
          });
        }
      }
      for (const item of consoleIssues.slice(0, 10)) {
        issues.push({ file: page, line: 0, rule: item.rule, severity: item.severity, message: item.message });
      }

      const fails = issues.filter((item) => item.severity === 'fail').length;
      const warns = issues.length - fails;
      const content = [
        formatRuntime(issues),
        '',
        `检查页面：${page}`,
        `视口：1440x900、390x844`,
        `截图：${shots.length ? shots.join('；') : '无'}`,
        `结果：${fails} 个失败，${warns} 个警告。`,
      ].join('\n');

      return {
        ...ok(content, `ui_check ${fails ? `${fails} 个失败` : '通过'}`),
        meta: { uiViolations: issues, uiFiles: [page], uiCheckFiles: [page] },
      };
    } catch (error) {
      return toolError(error);
    } finally {
      detach();
      await site?.close().catch(() => {});
    }
  },
};

export const uiAuditTool: Tool = {
  name: 'ui_audit',
  description:
    '扫描 CSS/HTML/JSX/TSX/Vue/Svelte 的 UI AI 味和结构问题：渐变、霓虹、玻璃拟态、紫蓝配色、大圆角、重阴影、emoji、假文案、令牌外硬编码颜色、缺 lang/viewport/alt、重复 id、伪按钮、标题层级。交付 UI 前必须调用。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件或目录，默认工作区根目录' },
      strict_tokens: {
        type: 'boolean',
        description: '是否把令牌外硬编码颜色视为失败；项目有 design-tokens.json 时默认开启',
      },
    },
    required: [],
    additionalProperties: false,
  },
  approval: 'never',
  async run(input, ctx: ToolContext): Promise<ToolResult> {
    try {
      const target = resolvePath(String(input.path ?? '.'), ctx);
      const strictTokens =
        typeof input.strict_tokens === 'boolean'
          ? input.strict_tokens
          : existsSync(join(ctx.workspace, 'design-tokens.json'));
      const { files, violations } = auditPaths([target], { strictTokens });
      const fails = violations.filter((item) => item.severity === 'fail');
      const content =
        `${formatViolations(violations)}\n\n扫描 ${files.length} 个 UI 文件：` +
        `${fails.length} 个失败，${violations.length - fails.length} 个警告。`;
      return {
        ...ok(content, `ui_audit ${fails.length ? `${fails.length} 个失败` : '通过'}`),
        meta: { uiViolations: violations, uiFiles: files },
      };
    } catch (error) {
      return toolError(error);
    }
  },
};
