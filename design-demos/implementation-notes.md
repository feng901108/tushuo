# 石墨工作台 / Graphite Ops · 正式应用落地记录

日期：2026-12-21 · 分支：main · 基线：`2527ef4`
方向依据：`design-demos/direction-approved.md`、`dir-1.html`
原型素材（`dir-*.html`、`spec.md`、`directions.md`）未改动。后端 `server/index.mjs` 未改动；API、数据模型、路由均未改动。

## 做了什么

- 正式 React 应用（登录、项目总览、白板工作区、管理后台、公开分享、全部弹窗 / 空态 / 加载态）统一到 Graphite Ops。
- 新增完整 **深色 + 浅色** 两套 token；首次默认深色（不跟随系统），手动切换、刷新保持。
- 结构上把首页改成了「窄图标轨 + 顶栏 + 项目索引表 + 上传条」，把工作区改成「顶栏 + 左侧图纸目录 + 中间图纸 + 右侧审阅 inspector」的三栏工作台。

## 主题系统

| 项目 | 实现 |
| --- | --- |
| 存储 | `localStorage['tushuo.theme']`，值 `dark` / `light`；所有读写都有 try/catch，Storage 被禁用时仍可切换当前页 |
| 根节点 | `<html data-theme="dark|light">`、`html.style.colorScheme` 同步，`meta[name=theme-color]` 同步（`#0a0e13` / `#f2f4f7`） |
| 首屏不闪 | `index.html` head 内联脚本在 React/CSS 加载前读 storage 并设置 `data-theme`，附带同色内联 `html` 背景；无存储时一律 `dark`（`colorScheme: light` 的系统也验证过仍是深色） |
| 状态管理 | `src/theme.ts`：`applyTheme / toggleTheme / initTheme / useTheme`（`useSyncExternalStore`）；监听 `tushuo:theme-change` 与跨标签 `storage` 事件；`main.tsx` 挂载前 `initTheme()` |
| 切换按钮 | `src/components/ThemeToggle.tsx`：`data-testid="theme-toggle"`、44×44、`aria-label` 随状态为「切换到浅色主题 / 切换到深色主题」、图标 Sun/Moon + `title`、键盘可操作 |
| 入口 | 登录 / 公开分享密码页 · 顶栏（`theme-corner`）；首页顶栏；工作区顶栏；管理后台顶栏；ProjectGate / 404 / 旧链接提示等 gate-screen 也有。公开分享解锁后的 Workspace 同样带切换按钮 |
| 打印 | 打印预览纸面 `.print-paper`、打印渲染 `src/print.ts`、输出 PNG/PDF 保持白底彩线，不随主题变化（core e2e 的像素断言仍通过） |

### token

`src/graphite.css` 顶部为 `html[data-theme="dark"]` / `html[data-theme="light"]` 两套 `--g-*` token。

- dark：`--g-bg #0a0e13`、`--g-bg-2 #0b1016`、`--g-surface #0e141b`、发丝线 `#1b2530 / #25313f / #334458`、正文 `#e7edf4`、信号蓝 `#3d7dff / #2c66e6`。
- light：石墨的浅色版本，冷灰白 `--g-bg #f2f4f7`、`--g-surface #ffffff`、冷灰线 `#dfe5ec / #cdd6e0`、炭黑正文 `#101922`、同一信号蓝 `#2c66e6`；不是 dir-2/dir-3 的暖纸风格。
- 原 `:root` 旧变量被重指向新 token（`--paper → --g-bg`、`--font-serif → --font-sans` 等），未重写的旧规则不会回到暖纸 + 衬线。
- 标题/正文统一系统无衬线；旧 `var(--font-serif)` 展示字全部失效。
- 约 990 行 `src/graphite.css` 在 `styles.css` 之后加载；所有规则带 `html[data-theme]` 前缀，稳定压过旧值。`styles.css` 只保留原有布局 / 功能样式，不再作为最终配色来源。
- 批注调色盘（砖红 / 松绿 / 藤黄 / 青墨）属于内容色，按原数据保留（色块、便签、标记、圈画），不当作旧主题残留。

## 主要界面的变化

- **项目总览** `HomePage.tsx`：去掉旧大标题 Hero + 暖纸手作装饰。改为窄图标轨（项目 / 怎么用 / 管理后台 / 退出）+ sticky 顶栏 + 「项目」标题 + 新建 / 上传 dropzone（细虚线、44px+ 可点）+ 项目索引表（项目 / 图纸 / 批注 / 最近更新 / 进入 / 删除）。项目行保留 `.project-card`、`[data-testid=project-card]`、`.project-card-main` 等测试与行为钩子；客户端模式、空态、加载 / 错误态、本机记录都保留并重绘。**账号模式不再显示旧 HOW IT WORKS 三卡与长导语**；未登录 dev 入口仍保留三步引导。
- **白板工作区** `Workspace.tsx`：顶栏 58px + 左侧 232px 图纸目录（当前图纸高亮、序号、条数、添加图纸、图纸信息、保存状态）+ `stage` 画布 + 右侧审阅 inspector（原 side-panel 改为船坞式全高右栏，可用原「批注」按钮开关，保留 `.is-open` 状态与移动端行为）。右侧标题按 dir-1 改为「批注 / 审阅意见」，详情页用「审阅意见 · 01」。所有原功能（添加 / 定位 / 删除批注、圈画、打印、分享、帮助、多图纸管理弹窗）不动。
- **登录 / 公开分享** `AccessGate.tsx`、`PublicSharePage.tsx`：石墨点阵背景 + 居中卡片 + 品牌标记 + 分段 tab；飞书、客户验证码 / 密码、管理员应急入口、公开分享密码 / 过期 / 失效态全部保留并重绘。
- **管理后台** `AdminPage.tsx`：顶栏、统计条、tabs、客户 / 团队卡片、客户编辑弹窗、凭据弹窗、拒绝页全部石墨化。
- **弹窗 / 帮助 / 分享 / 打印 / 图纸管理**：`Modals.tsx` 与 Workspace 内联弹窗的所有视觉由 graphite.css 覆盖（未改 Modal 行为）。
- **品牌** `Logo.tsx`：BrandMark 改为原型里的窄框 + 信号蓝点，颜色接 `--g-*` token，深浅主题自适应。

## 修改 / 新增文件

修改：
`index.html`、`package.json`、`src/main.tsx`、`src/App.tsx`、`src/AccessGate.tsx`、`src/components/HomePage.tsx`、`src/components/AdminPage.tsx`、`src/components/PublicSharePage.tsx`、`src/components/Workspace.tsx`、`src/components/Logo.tsx`、`src/cad/BoardOverlay.tsx`（标记标签 inline 背景 `#fffdf8` → `#ffffff`）、`src/cad/engine.ts`（新增只读 `isDrawingFullyVisible` helper，无坐标换算改动）、`tests/e2e.mjs`（仅把框选打印起点的 x 150 → 250，因为左侧新增 232px 图纸目录；移动端开面板的等待改为等过渡结束）。

新增：
`src/theme.ts`、`src/components/ThemeToggle.tsx`、`src/graphite.css`、`tests/theme-e2e.mjs`、`tests/dock-e2e.mjs`、`design-demos/impl-shots.mjs`、`design-demos/implementation-notes.md`、`design-demos/shots/impl-*.png`。

未改：`design-demos/dir-*.html`、`spec.md`、`directions.md`、`server/index.mjs`、`src/api.ts`、`src/types.ts`、打印引擎。

## 验证

以下均在最终改动上执行（若最后一次 e2e 结果在这里更新后一致）：

| 命令 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | 通过（无输出） |
| `pnpm build` | 通过（vite 构建成功） |
| `pnpm test:api` | 通过（24 pass / 0 fail） |
| `pnpm test:e2e` | core e2e → accounts e2e → theme e2e → **dock e2e** 全部 PASS（最终一次完整运行 EXIT:0；core / accounts 的关键覆盖未删） |

测试稳健性：core e2e 在移动端打开审阅面板后原先固定 `waitForTimeout(450)` 再量 boundingBox；本机有一次在 CAD 忙碌时过渡未完成导致误报，现改为 `waitForFunction` 等过渡真正结束（并保留 390px 视口内断言），不降低覆盖。

新增 `tests/theme-e2e.mjs` 并串入 `test:e2e`，覆盖：

1. 系统 `prefers-color-scheme: light` 下首次访问仍 `data-theme=dark`，且不写 localStorage；
2. 登录页 `theme-toggle` 为 44×44、`aria-label` 随状态变；点击 → `light` + localStorage；刷新保持；切回 `dark`；
3. 登录后：首页 / 工作区 / 管理后台 / 公开分享密码页 / 公开分享工作区 都能找到 `theme-toggle` 并切换；刷新保持；
4. 浅色主题 body 背景为 `rgb(242, 244, 247)`（确实走 light token，不是换文案）；
5. 390×844 移动端浅 / 深两主题可用、toggle ≥44px、`document.scrollWidth <= innerWidth` 无横向溢出；
6. 全程 console / pageerror 为 0。
7. 账号模式首页 `.home-how` 不存在、旧「三步，不讲 CAD 术语。」文案为 0；工作区右栏 h2 为「审阅意见」且页面不再出现「WHITEBOARD」。

另做了一次人工审计：遍历 home / workspace / admin 的深浅主题计算样式，比对旧 `styles.css` 全部 hex 旧色，只剩一个被 `display:none` 的旧 `topbar-sep`（不可见）；常见宽度 1440→390 的 home / workspace 无横向溢出。

`tests/dock-e2e.mjs`（同样串入 `test:e2e`）覆盖桌面三栏 dock（本地模式上传 DXF → 真实 UI 加便签）：

1. 1440×900 打开审阅栏：`stage.width = canvas 列 + 340px inspector 列`、`panel.left == stage-main.right`（不重叠）、`.board-overlay` 与 `#cad-canvas` 四边误差 ≤1.5px、`.view-tools` 位于缩窄后的画布列内；
2. dock 打开时在画布 42% / 55% 点击放下便签：锚点渲染就在点击处（≤1.5px）；关闭 dock 后画布恢复整宽、适配视图重新缩放（锚点相对画布中心的偏移按宽度比缩放 ≤3px）、锚点仍在画布内；再打开回到同一屏幕锚点（≤2px）；
3. dock 打开时拖便签 +60/+40：锚点像素位移 1:1，世界坐标保存到 API；
4. dock 打开时窗口 1440×900 → 1320×860：仍是三栏、overlay 仍与 canvas 等大、适配视图按新宽度重新缩放；
5. dock 打开时框选打印：`.print-selection-layer` 与 canvas 等大，拖框后的打印预览自然宽高比 = 框选宽高比（<2% 误差）、预览 ≥2000px；
6. 1100px 宽时 `side-panel` 回退为 `position:absolute` 抽屉、canvas 占满 stage；回到 1440 又是 dock；
7. console / pageerror 为 0。

坐标不偏的根本原因：`.stage-main` 同时包住 canvas 与所有 overlay / selection / tools；BoardOverlay 用 `view.worldToScreen` + `canvas.getBoundingClientRect()` − `overlay.getBoundingClientRect()` 相对定位，PrintSelection 用自身 overlay 矩形 + `clientPointToWorld`。dock 只改变容器宽度，CAD viewer 的 `autoResize` ResizeObserver 会 `refreshViewSize → layoutViewManager.resize → viewResize/viewChanged`，所以 overlay/canvas 始终同大、同一换算。**没有改任何 CAD 坐标换算代码**。

### 自检后修掉的问题

1. **账号首页仍是营销页**：移除账号模式的 HOW IT WORKS 三卡，长导语换成单行短句；上传 / 新建区与项目索引保留；dev 未登录入口才留引导（lead 收尾要求）。
2. **审阅栏标题残留**：把全大写小字「WHITEBOARD」换成主标题「审阅意见 / 批注」，详情页 header 也改为「审阅意见 · 01」（lead 收尾要求）。
3. **浅色左栏标题断行难看 + 文件名截断**：左栏加宽到 232px，项目标题 15px + 两行平衡 clamp；图纸项改为「上行文件名占满整行、下行条数」两行栅格，`tea-bar-second-floor.dxf` 完整显示。
4. **禁用主按钮对比度**：`.btn.primary:disabled` 从半透明蓝改为灰底灰字（深 / 浅主题各用 token），避免「飞书尚未配置」看起来像可点的蓝色 CTA。
5. **白底打印 / 画布被主题污染**：`.print-paper` 与打印输出保持白底；core e2e 的 `whitePct` 断言仍通过。
6. **旧暖色残留**：首页移除旧 Hero / grain / 暖纸装饰；调色盘色保留为批注内容色；隐藏的旧 `topbar-sep` 不再显示。
7. **顶部栏 / 侧栏在浅色下按钮对比度**：所有文字与次要按钮改用 `--g-text-2/#3f4c59`、`--g-text-3/#566474`、accent `#2c66e6 / #1f55c9`，经对比度计算 ≥4.5。
8. **复核追加：右栏从覆盖式浮层改为真 dock**：`Workspace.tsx` 把 stage 的 canvas 等内容包进 `.stage-main`，`<aside class="side-panel">` 独立成 flex 列；`graphite.css` 在 `@media (min-width:1200px)` 把 `.side-panel.is-open` 变成 `position:relative; flex:0 0 340px`，并保持移动端的绝对定位抽屉。另加「fitted 视图在容器宽度变化后自动重新 fit」（不改坐标换算，缩放过的视图不动），保证打开右栏时整张图纸仍完整可见，而不是被视口裁掉一半。e2e 见上。

## 截图

自检截图（1440×900；移动 390×844）：

- `design-demos/shots/impl-login-dark.png` / `impl-login-light.png`
- `design-demos/shots/impl-home-dark.png` / `impl-home-light.png`
- `design-demos/shots/impl-workspace-dark.png` / `impl-workspace-light.png`（无右栏，整宽画布）
- `design-demos/shots/impl-workspace-dark-panel.png` / `impl-workspace-light-panel.png`（打开审阅意见 → 左目录 / 中图纸 / 右审阅三栏 dock，整图适配）
- 回归截图：`tests/artifacts/dock-01-open.png`、`dock-02-dragged.png`、`dock-03-print-preview.png`
- `design-demos/shots/impl-admin-dark.png` / `impl-admin-light.png`
- `design-demos/shots/impl-share-gate-dark.png` / `impl-share-gate-light.png` / `impl-share-workspace-light.png`
- `design-demos/shots/impl-home-mobile-light.png`、`impl-workspace-mobile-light.png`、`impl-workspace-mobile-light-panel.png`

回归测试同时输出 `tests/artifacts/theme-01…theme-10-*.png`。

自检脚本：`node design-demos/impl-shots.mjs`（启动隔离临时 server，管理员应急登录，用演示 DXF 新建项目，走真实 UI 加一条便签，再抓图；不写生产数据）。

## 主观取舍 / 未决

- **右侧审阅面板：桌面真 dock，窄屏抽屉**：≥1200px 时 inspector 占独立 340px 列，画布列真正缩窄；<1200px 与移动端保持原绝对抽屉（不改变移动端已验证的交互与打印选区）。dock 打开时若当前是整图适配视图，会先等 viewer autoResize 完成再调用既有 `fitDrawing(view)` 重新适配，保证整图可见；用户已缩放 / 平移的视图不会被重置。仍未改 CAD 坐标换算。
- **左侧 232px 图纸目录是桌面专属**：≤1080px 隐藏（仍可从顶栏「图纸」按钮打开原图纸管理弹窗）；移动端顶栏隐藏品牌文字与按钮文字，只有图标 + 数量。
- **画布保持整块白色**（图纸即亮面），没有做 dir-1 那种深色点阵背景里悬浮白纸的内缩式排版；内缩会改变 overlay / 打印坐标，风险大，故未做。
- **首页 dev 未登录入口仍保留三步说明与全部引导文案**，账号登录后仅剩索引 + 上传 / 新建区（按 lead 要求）。
- **批注调色盘（砖红 / 松绿 / 藤黄 / 青墨）** 保持原数据与颜色，它们是用户内容色而非主题色；深色主题下便签仍是浅色贴纸（在白色图纸上）。
- 未改后端、未改 API。已由 lead 复核后提交 `00783dc` 并推送；2026-12-21 09:55 仅替换生产 `dist`（备份 `/opt/backups/tushuo/dist-before-graphite-20261221-095524.tgz`），生产浏览器验收默认 dark → 手动 light → 刷新保持 light。

---

2026-12-21 后续（HEAD e2c1270 之后）：**登录闪烁修复（auth boot）+ 画布批注卡片折叠**，见 `design-demos/fixes-auth-boot-fold.md`。

2026-12-23 后续：**粘贴 / 整页拖拽上传批注附件 + 图片批注大图查看**，见 `design-demos/fixes-paste-lightbox.md`。
