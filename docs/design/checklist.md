# UI 交付自检

交付前逐条回答，任一不过就重写：

## 视觉与令牌

1. `no-gradient` / `no-neon-glow` / `no-glass` 是否全部为「否」？
2. `no-ai-palette`：是否没有紫蓝 AI 配色？
3. `no-big-radius`：矩形圆角是否 ≤ 8px？
4. `no-heavy-shadow`：是否只有单层阴影？
5. `no-emoji` / `no-lorem`：是否没有 emoji 和假文案？
6. `no-gradient-hero`：是否没有居中大标题 + 渐变按钮？
7. `token-color-only`：颜色、间距、字号、圆角、阴影是否全部来自令牌？

## HTML 结构

8. 是否有 `<!doctype html>`、`<html lang>`、viewport meta、有内容的 `<title>`？
9. 是否只有一个 h1，标题层级不跳级？
10. 图片是否都有 `alt`（装饰图用 `alt=""`）？
11. 输入框是否都有 label 或 `aria-label`？按钮是否有可访问名称？
12. 可点击元素是否用 `button` / `a`，而不是 `div onclick`？
13. 是否有重复 `id`？

## 交互与响应式

14. 交互元素 8 态是否齐全？
15. 键盘 Tab / Shift+Tab / Esc 是否可用？弹层焦点是否被困住？
16. 正文对比度是否 ≥ 4.5:1？
17. `prefers-reduced-motion` 下是否没有动画？
18. 375px 窄屏是否可用，输入框和弹层是否被遮挡？

## 运行时验证

19. `ui_check` 跑了 1440 和 390 两个宽度？
20. 没有横向溢出、文本撑破、过小点击区域？
21. 控制台没有报错，资源没有 404？

## 命令

```bash
node scripts/check-ui.mjs <你的 UI 文件或目录>
npm run ui:check
npm run eval
npm test
```
