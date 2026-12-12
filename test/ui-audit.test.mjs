// UI 静态审计规则：结构、可达性和运行时前置检查的回归测试。
import { auditText } from '../src/util/ui-audit.ts';
import { allTools } from '../src/tools/index.ts';

let passed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    process.stdout.write(`  ok   ${name}\n`);
  } else {
    failures.push(name);
    process.stdout.write(`  FAIL ${name}${detail ? ` (${detail})` : ''}\n`);
  }
}

const rules = (file, text, options = {}) => auditText(file, text, options).map((item) => item.rule);
const fails = (file, text, options = {}) =>
  auditText(file, text, options)
    .filter((item) => item.severity === 'fail')
    .map((item) => item.rule);

const good = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>订单</title>
  <style>
    :root { --panel: #fff; --text: #111; }
    body { background: var(--panel); color: var(--text); }
    .row { height: 100dvh; }
  </style>
</head>
<body>
  <main>
    <h1>订单</h1>
    <h2>筛选</h2>
    <label for="q">搜索</label>
    <input id="q" name="q">
    <button type="button">查询</button>
    <img src="chart.png" alt="近七天订单趋势">
  </main>
</body>
</html>`;

check('合格页面没有结构失败', fails('good.html', good).length === 0, fails('good.html', good).join(', '));

const bad = `<!doctype html>
<html>
<head><title></title></head>
<body>
  <h3>跳级标题</h3>
  <img src="a.png">
  <div onclick="go()">继续</div>
  <button></button>
  <input name="email">
  <div id="x"></div><span id="x"></span>
  <style>
    .hero { height: 100vh; background: linear-gradient(#000, #fff); }
    button:focus { outline: none; }
  </style>
</body>
</html>`;

const badRules = rules('bad.html', bad);
for (const rule of [
  'html-lang',
  'viewport-meta',
  'img-alt',
  'click-semantics',
  'heading-order',
  'button-name',
  'input-label',
  'duplicate-id',
  'vh-mobile',
  'focus-visible',
  'no-gradient',
]) {
  check(`坏页面命中 ${rule}`, badRules.includes(rule), badRules.join(', '));
}

check('title 空白也算缺失', rules('t.html', '<html lang="zh"><head><title> </title></head></html>').includes('title-missing'));

check(
  'JSX 图片也查 alt',
  rules('App.tsx', 'export const A = () => <img src="x.png" />;').includes('img-alt'),
);

check(
  'ui-allow 可以单条豁免',
  !rules('allow.html', '<html><body><img src="x" ui-allow: img-alt></body></html>').includes('img-alt'),
);

check(
  '硬编码颜色严格模式仍然生效',
  fails('style.css', '.a { color: #ff0000; }', { strictTokens: true }).includes('token-color-only'),
);

check('ui_check 已注册', allTools.some((tool) => tool.name === 'ui_check'));
check('ui_audit 已注册', allTools.some((tool) => tool.name === 'ui_audit'));

if (failures.length) {
  process.stdout.write(`\n${passed} 项通过，${failures.length} 项失败：${failures.join(', ')}\n`);
  process.exit(1);
}
process.stdout.write(`\n${passed} 项通过，0 项失败\n`);
process.exit(0);
