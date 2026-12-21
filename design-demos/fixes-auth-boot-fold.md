# 登录闪烁 + 画布批注卡片折叠 · 落地记录

日期：2026-12-21（HEAD `e2c1270` 之后）· 已提交 `51d2108` 并部署生产
相关 Timeline：tree=`fe62f3f826e8d5c3`，tasks=`auth-flash`、`note-fold`、`verify`、`publish`
后端 `server/index.mjs`、API、数据模型、路由与打印合成逻辑均未改。

---

## 1. 登录闪烁：状态回来前只显示中性启动页

### 根因
`AccessGate.tsx` 在 `state === 'loading'` 时仍渲染整个 `.login-screen`（左侧品牌展示 + 右侧面板），
只是把右栏内容换成「正在检查登录状态…」。已登录用户刷新时，要等 `/api/auth/status` 返回
才会直接进 App，这段时间就「闪一下登录页」。

### 修复
`state === 'loading' || state === 'error'` 时，在渲染登录页之前提前返回一个新的中性启动页：

```
<div className="gate-screen auth-boot" data-testid="auth-boot" data-state="loading|error">
  <ThemeToggle className="theme-corner" />
  <BrandMark size={48} />
  TUSHUO · 设计沟通白板
  正在打开工作台
  ( spinner ) 正在确认访问权限，请稍候
  [ progress track ]
</div>
```

- 没有登录表单、没有「登录 / 欢迎回来 / 手机号」等登录文案，也不是 `.login-screen`。
- `status` 返回后：`authEnabled && !authenticated` → 原登录页；`authenticated`（HttpOnly cookie 会话）→ 直接 App；
  `authEnabled=false`（本地 dev）→ App。认证仍完全依赖 `getAuthStatus()`（cookie），**没有用 localStorage 冒充已登录**。
- 错误态也留在启动页：显示「暂时无法连接服务」+ `data-testid="auth-boot-retry"` 重试按钮 → `setCheckRound(n+1)` 重新请求 status。
- `ThemeToggle` 保留（`[data-testid="theme-toggle"]`，44px）。
- 登录页去掉原来的 `login-state` loading/error 分支；`state === 'login'` 时才渲染 `.login-screen`（testid 仍为 `access-gate`）。

涉及：`src/AccessGate.tsx`、`src/graphite.css`（`.auth-boot` 一节）。

### 回归：`tests/auth-boot-e2e.mjs`
用 Playwright route 把 `/api/auth/status` 人为延迟 900ms，并用 `MutationObserver` 记录整条生命周期里
`.login-screen` / `[data-testid="login-form"]` / `.login-panel-title` 是否**曾经**进入 DOM（不只检查最终状态）。

1. 已登录 cookie + 延迟：先看到 `auth-boot`（文字「正在打开工作台」、无「登录」字样、无 login-form / access-gate），
   随后 `home-header` + `home-account`；探针证明 loginScreen/loginForm/loginTitle 全程从未出现。刷新（用户真实场景）再验一次。
2. 未登录（并预先往 localStorage 塞 `tushuo.account` / `tushuo.authenticated` / `tushuo.session` 伪造）：
   仍先 boot → 再登录页；伪造 localStorage 不会进入首页；管理员应急入口正常登录仍可进首页。
3. `/api/auth/status` 第一次 500：`auth-boot[data-state=error]` + 重试；点重试 → 恢复进首页，未回退登录页。
4. 全程 console / pageerror 为 0（只忽略故意模拟的那次 500 资源报错）。

截图：`tests/artifacts/auth-boot-01-loading.png`、`auth-boot-02-login-after-boot.png`、`auth-boot-03-error-retry.png`。

---

## 2. 画布批注卡片折叠（不是右侧清单）

### 状态与持久化
新增 `src/foldState.ts`：

- localStorage key **`tushuo.annotations.folded.v1`**，结构 `{ [projectId]: [itemId, ...] }`（project + item）。
- 读写全部 try/catch；storage 被禁时仍可在当前页面临时折叠（只是不持久化）。
- 首次无记录 = 空集合 = **全部展开**（保留旧行为）。
- 存的是「被收起的 item id」：`全部收起` 把当前图纸的 ids 加进去 → 之后新加的批注 id 不在集合里 → 默认展开，可正常看/填。
- `Workspace` 用 `useState<Set<string>>(() => new Set(readFoldedIds(initialProject.id)))`，并用 effect 写回。
- 切换图纸按 item id 各自生效（同 project）；重进项目/刷新按 project id 读回。
- 选中 = 展开：`selectItem`（画布编号、右侧清单、定位）调用 `revealItem(id)`；`addItemAt` 也 reveal 新条目（双保险）。

### 交互
- **全局控制条**（画布内，`.stage-main` 底部居中，`.fold-bar`）：
  - `data-testid="fold-bar"`（`role=group aria-label="画布批注卡片展开控制"`）
  - `data-testid="fold-expand-all"` → 「全部展开」；`data-testid="fold-collapse-all"` → 「全部收起」
  - `data-testid="fold-count"` → 「n/N 已收起」当前图纸计数（手机上隐藏文字，只留两个按钮）
  - 已全展开时「全部展开」disabled；已全收起时「全部收起」disabled；当前图纸无批注时不渲染控制条。
  - 桌面 / 手机都可点（手机 `bottom:54px` 位于 `mobile-hint` 上方，390 宽内不溢出）；打印选择 / 放置 / 圈画模式中自动隐藏。
- **收起后**：`.board-item.is-collapsed` → `.item-card` / `.pin-label-wrap` 隐藏；`.region-shape.is-collapsed` → 圈画填充多边隐藏。
  只剩原来的编号锚点（`.anchor-badge`，仍可点击、可键盘 Enter/Space；`aria-expanded` 同步）。
- **展开的卡片有折叠按钮**：
  - 图片 / 视频 / 便签卡片：拖拽条 `.item-drag-zone` 右端的 `.item-fold-btn.card-fold-btn`（ChevronUp，aria-label「收起第 N 条…」）。
  - 标记 pin：`.pin-label-wrap` 里 pin 标签右侧的 `.item-fold-btn.pin-fold-btn`（结构从单个 button 改为 wrap + label + fold）。
  - 圈画 region：锚点右侧的 `.item-fold-btn.region-fold-btn`（仅展开时显示）。
  - 折叠按钮 onPointerDown/onClick 都 stopPropagation；拖拽条按下时若目标是 button 则不开始拖动 → 原拖动不变。
- **点编号**：仍走原来的 `onSelect` → `selectItem()` → reveal 这一条 + 选中 + 开右侧详情；只展开被点的那条，其它保持收起。
- **只读分享**：折叠是本地视图偏好，不是内容修改；公开只读页可用控制条 / 单条折叠 / 持久化（readOnly 仍禁止拖动与编辑）。
- **打印**：`composePrintImage` 从数据合成，不读 DOM 折叠状态 —— 折叠不改变打印内容，打印 / 白底彩线 / 导出未改。
- **手机**：沿用手机构建既有设计（画布只显示编号锚点，详情在右侧抽屉）；控制条仍显示可点、会更新并持久化同一折叠状态，e2e 验证按钮在 390 宽内可点且无横向溢出。

### 回归：`tests/fold-e2e.mjs`
本地模式上传 demo DXF → 用 API 给第一张图纸种 **5 种批注**（便签 / 标记 / 图片 / 视频 / 圈画，真实上传素材）→ 真实 UI 验证：

1. 默认（无记录）全部展开：3 张卡片 + pin 标签 + 圈画多边形都可见，5 个编号锚点可见，fold-count `0/5 已收起`。
2. 点「全部收起」：卡片/pin/region 都不可见、5 个编号仍可见、折叠 ids 写进 localStorage。
3. 点便签编号：**只有这一条**展开并被选中（详情标题 = 便签标题）；`aria-expanded` 正确；卡片折叠按钮可收起；pin/region 展开时也有各自折叠按钮。
4. 刷新：折叠状态保持（只有那条便签展开，其它 4 条仍收起）。
5. 上传第二张图纸：空图纸无控制条；新加便签默认展开；「全部收起」后再加一条 → 新条目**可见、可编辑、可保存**，旧便签保持收起。
6. 切回第一张图纸：第一张的折叠状态原样保持；「全部展开」→ 5 种批注全恢复，同时第二张图纸的折叠 id 不受影响；切到第二张 → 自己的折叠状态仍正确（各图纸独立）。
7. 390×844 手机：控制条在视口内可点、「全部收起/全部展开」更新状态、无横向溢出。
8. 只读分享（新 context）：默认全展开；「全部收起」只留编号；刷新保持；「全部展开」恢复。
9. 全程 console / pageerror = 0。

截图：`tests/artifacts/fold-01-expanded.png`、`fold-02-collapsed.png`、`fold-03-one-expanded.png`、
`fold-04-new-note-after-collapse.png`、`fold-05-readonly-collapsed.png`。

---

## 新增 / 修改文件

新增：
- `src/foldState.ts`
- `tests/auth-boot-e2e.mjs`
- `tests/fold-e2e.mjs`
- `design-demos/fixes-auth-boot-fold.md`（本文）

修改：
- `src/AccessGate.tsx`（中性 auth boot + error/retry + 登录页分支精简）
- `src/graphite.css`（`.auth-boot`；折叠的 `.fold-bar` / `.fold-btn` / `.item-fold-btn` / `.pin-label-wrap` / `.is-collapsed` / 手机规则）
- `src/cad/BoardOverlay.tsx`（`collapsedIds` / `onToggleCollapse` props；is-collapsed class；编号点击/键盘；pin wrap + 各类型折叠按钮）
- `src/components/Workspace.tsx`（foldedIds state + localStorage 读写 effect；reveal / setItemFolded / collapseAll / expandAll；fold bar；BoardOverlay props）
- `package.json`：`test:e2e` 串为
  `node tests/e2e.mjs && node tests/accounts-e2e.mjs && node tests/auth-boot-e2e.mjs && node tests/theme-e2e.mjs && node tests/dock-e2e.mjs && node tests/fold-e2e.mjs`

未改：`server/index.mjs`、`src/api.ts`、`src/types.ts`、`src/print.ts`、CAD 坐标换算、Graphite 主题 token。

## 验证（最终改动上）

| 命令 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | ✅ |
| `pnpm build` | ✅ |
| `pnpm test:api` | ✅ 25 pass / 0 fail |
| `pnpm test:e2e` | ✅ 一次完整运行 EXIT:0，6 个脚本全 PASS：core → accounts → **auth-boot** → theme → dock → **fold** |

- 新测试：`tests/auth-boot-e2e.mjs`、`tests/fold-e2e.mjs` 均已串入 `package.json` 的 `test:e2e`。
- 原有 core e2e（含拖拽 / 选中 / 打印 / 手机抽屉）、accounts-e2e、theme-e2e、dock-e2e 全部保持通过，未删任何覆盖。
- 之前 dock-e2e 的偶发时序抖动未在本轮复现（本轮未改其等待逻辑）。

## 取舍 / 遗留

- **登录启动页跟随 Graphite 主题 token**（默认深色 / 已选浅色），登录页本身是既有固定浅色；所以「未登录首次访问」会短暂看到深色 boot 再进浅色登录页。它是中性的「正在打开工作台」，不是登录表单。已登录的深色用户刷新时视觉是连续的。
- 历史上「缩小到概览时自动只留编号」的 `--card-visibility` 规则保留（ratio < 0.72 时卡片隐藏）——这是原有行为，折叠状态只是叠加在它之上；因此把面板打开时的窄幅适配视图存盘后、在更宽窗口刷新，可能正好落在 0.72 阈值下（本轮未改该阈值）。
- 手机仍沿用「画布只显示编号、点开看右侧详情」的既有设计；全局折叠条可点、状态会持久化，但不会在手机上把卡片重新显示出来（保持原 E2E 对手机「卡片不可见」的断言）。
- 单条折叠按钮在 fit 视图下随 `--card-scale` 等比缩小（与卡片内文字一致），要放大后才能更好点中；点编号展开本身不受此影响。
- 折叠状态只存在本机 localStorage；同一浏览器同源不同标签不会即时同步（暂无 storage 事件监听）；未做服务端同步（需求明确是 localStorage）。
- 打印不读折叠状态（保留原有「包含批注」选项控制）；批注被折叠后仍会被打印进「包含批注」结果。
