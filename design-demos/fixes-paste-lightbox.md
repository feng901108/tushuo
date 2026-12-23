# 粘贴 / 整页拖拽上传批注附件 + 图片批注大图查看

日期：2026-12-23 · commit `3e7039b`，已部署到 juguang-volc
相关 Timeline：tree=`c2ed345cc74f136f`，tasks=`paste-drop`、`image-lightbox`、`verify`、`publish`
未改 `server/index.mjs`、API、数据类型、`src/print.ts`、CAD 坐标换算。

---

## A. 粘贴 / 整页拖拽快速上传批注附件

### 之前
`Workspace.tsx` 只在 `<main className="stage">` 上有 dragenter / dragover / dragleave / drop，
调用 `placeDroppedFiles(files, clientX, clientY)`；剪贴板粘贴完全没有，拖到顶栏 / 左侧图纸目录 /
页面其它区域则由浏览器接管（可能直接打开文件）。

### 现在
`Workspace.tsx` 里改为 **window 级** 的 `dragenter / dragover / dragleave / drop / paste` 监听
（原 stage 级 handlers 删掉；`.canvas-drop-hint` 换成整页的 `.workspace-drop-hint`）。

生效条件 `mediaImportEnabled`：

```
canAnnotate && loadState === 'ready' && view
  && !printMode && !placing && !regionTool && !uploadingMedia && !drawingBusy && !deletingDrawingId
  && !printState && !shareOpen && !helpOpen && !drawingsOpen && !lightboxId
```

其它时候（只读分享、打印预览、放置/圈画模式、上传中、图纸上传/删除中、各弹窗、大图查看器）
监听器不挂载，拖入/粘贴不会误触工作区上传。

- **粘贴**：`clipboardData.files`（空则再从 `clipboardData.items` 里取 `kind === 'file'` 的 `getAsFile()`）。
  - 没有文件（纯文本 / HTML）→ 直接 return，**不 preventDefault**；输入框 / textarea 里粘贴文本照旧。
  - 有文件 → `preventDefault()` → 交给 `placeDroppedFiles(files, 画布中心)`；即使焦点在输入框里也会上传（并 preventDefault）。
  - 多文件允许，错位放置。
- **拖拽**：
  - 仅 `dataTransfer.types` 含 `Files` 才接管；拖动文字/链接不显示提示、不处理。
  - 用 `dragenter` / `dragleave` 深度计数避免在子元素间移动时闪烁；`drop` / 窗口 blur 归零。
  - `dragover` 时 preventDefault + `dropEffect = 'copy'`。
  - `drop` 时：**落点在 canvas 矩形内 → 用真实 clientX/clientY**；在画布外（顶栏 / 左侧图纸目录 /
    右侧审阅栏 / 任意页面位置）→ 用 **画布中心**。多文件在落点基础上每张 +24px 阶梯错位，并
    clamp 在 canvas 内（±24px 边距）→ 新批注不会落到可见区域之外。
- **拖拽提示**：整页 fixed 遮罩 `.workspace-drop-hint`（`data-testid="workspace-drop-hint"`，`role=status`，
  `pointer-events:none`）：图标 + 「松手上传图片 / 视频为批注」+ 落点说明 + 支持格式；
  dragleave 归零 / drop / 进入 blocked 状态（如弹窗、上传中）时消失。
- **无效类型**：沿用原来的错误文案（「这里只接收参考图片和视频；DWG / DXF 图纸请在首页上传…」）；
  如果是混合拖入（有效+无效），先提示「已忽略 N 个不支持的文件…」再上传有效文件。
- 上传逻辑不变：仍走 `uploadMediaAt` → `uploadAsset` → `createBoardItem` → `addItemAt`
  （自动选中、展开该条、打开右侧详情、自动保存）。`uploadingMedia` 上传进度、错误 toast、`createdAt`、
  `width`、调色盘、折叠状态（新条目默认展开）全部沿用原逻辑。
- `file.name`/`file.type` 判定仍用原 `kindOfMedia`（image/* 或扩展名 / video/* 或扩展名）。

### 代码点
- `Workspace.tsx`
  - `dragOverCanvas` → `dragOverWorkspace`；新增 window 级 effect（`mediaImportEnabled` 驱动）
  - `placeDroppedFiles`：多文件偏移改为 clamp 在 canvas 内，无效文件计数提示
  - 删除 `onStageDragEnter/Over/Leave/Drop` 与 `<main>` 上的 drag props
  - `.stage-main` 里的旧 `.canvas-drop-hint` 换成 `.workspace-drop-hint`（ws-body 之后）
- `graphite.css`：`.workspace-drop-hint` 一套（fixed、z-index 60、遮罩、虚线框、图标、手机字号）

---

## B. 图片批注点开查看大图

### 组件
新增 `src/components/ImageLightbox.tsx`（`createPortal(..., document.body)`）。

- `role="dialog"` `aria-modal="true"` `aria-labelledby="image-lightbox-title"`，`data-testid="image-lightbox"`
- 深色遮罩 `rgba(3,6,10,.92)`；图片 `max-width: 92vw`（= frame 的 92vw）`max-height: 84vh`，`object-fit: contain`，白色底；
- 白色标题 + 「图片批注 · 查看大图」kicker + 说明正文（标题 2 行、正文 2 行 clamp）；44px 关闭按钮
  `data-testid="image-lightbox-close"` `aria-label="关闭大图"`；
- 关闭方式：关闭按钮 / `Escape`（window capture，且 Workspace 的 Escape 在 lightbox 打开时不再处理）/
  点击遮罩空白（`event.target === currentTarget`）；点击图片本身不会关。
- 焦点：打开时聚焦关闭按钮，Tab 在 dialog 内循环（focus trap），关闭时把焦点还给打开前的元素；
  打开时 `body.style.overflow='hidden'`，关闭恢复。
- 只读分享页也走同一个 Workspace，因此同样可用（不改任何数据）。

### 打开入口
1. **画布图片缩略图**（`.item-media-image img`，`.item-image-thumb`，`data-testid="item-image-<id>"`）：
   - 普通点击（无拖动）→ `BoardOverlay` 的 drag `moved` 阈值判定：`beginDrag` 记下
     `openImageOnTap`（pointerdown 落在 `.item-image-thumb` 上）；`finish` 时仅当 `!moved && !cancelled`
     才 `onOpenImage(item)` —— 从图片上按住拖动仍然拖动批注（位移 >3px 即 moved），不会弹大图。
   - 只读分享：`beginDrag` 的 `readOnly` 分支在 `onSelect` 后，如果 pointerdown 落在 `.item-image-thumb` 上
     也 `onOpenImage(item)`（只读本来就不能拖动）。
   - 缩略图 `role="button"` / `tabIndex=0` / `aria-label="查看大图：…"` / Enter、Space 打开。
   - 另加可见放大镜按钮 `.item-zoom-btn`（`data-testid="item-zoom-<id>"`，`aria-label="查看大图：…"`，
     位于图片右上角，pointerdown/click 均 stopPropagation，不会启动拖动）。
2. **右栏详情**（`.detail-preview img`）：图片换成 `<button type="button" class="detail-image-open"
   data-testid="detail-open-image" aria-label="查看大图：…">` 包 `img` + 可见「查看大图」角标；
   点击即开。手机端画布本来只显示编号（原设计），走这条详情入口仍可看大图。
3. 视频保持内嵌 `<video controls>`，不做 lightbox。

### 状态 / 关闭
- `Workspace` 新增 `lightboxId` state；`lightboxItem = project.items.find(... type==='image' && assetId)`；
  `openImageLightbox(item)` 设置 id；`<ImageLightbox src={assetUrlFor(...)} title body alt onClose>` 渲染。
- `activeDrawingId` 改变时 `useEffect` 清掉 `lightboxId`（切图/安全）。
- 打开 lightbox 时 `lightboxId` 让 `mediaImportEnabled` 变 false → 拖拽/粘贴监听暂时卸载。
- 不改原图文件、不改项目数据、不触发保存。

### 代码点
- 新增 `src/components/ImageLightbox.tsx`
- `src/cad/BoardOverlay.tsx`：`onOpenImage` prop；`DragState.openImageOnTap`；`readOnly` 分支 &
  `finish`（`!moved && !cancelled`）调用 `onOpenImage`；图片缩略图 `item-image-thumb` + `item-zoom-btn`。
- `src/components/Workspace.tsx`：`lightboxId` / `lightboxItem` / `openImageLightbox`；
  `<ImageLightbox>`；`.detail-image-open` 按钮；Escape guard + 切图清空。
- `src/graphite.css`：`.item-media-image` position / `.item-zoom-btn` / `.detail-image-open` /
  `.detail-image-zoom` / `.image-lightbox` / `.lightbox-*`（含 ≤760px 的字号与 clamp）。

---

## 测试：`tests/paste-lightbox-e2e.mjs`（已串入 `test:e2e` 末尾）

本地模式上传 demo DXF → 1440×900 走完整流程（真 Chrome + 合成 ClipboardEvent / DragEvent，
上传走真实 `/api/.../assets`，并检查上传后的 asset 真的可下载）：

1. 文本域里纯文本粘贴：`defaultPrevented === false`、textarea 值不变 → 不影响输入框原有粘贴。
2. 焦点在 textarea 时粘贴 PNG 文件：`preventDefault === true` → 新增 `image` 批注；API 有 assetId /
   createdAt；GET asset 200 且 >1000 字节；填标题保存；上传进度状态清空。
3. 多文件粘贴（两张 PNG）：新增 2 条 image 批注、坐标错开、anchor 都在 canvas 可见区域内。
4. 无效类型（真实拖入 `note.txt` File）：toast 包含「只接收参考图片和视频」，没有新增条目，提示消失。
5. 整页拖拽：
   - dragenter+dragover → `workspace-drop-hint` 出现（文案正确）→ dragleave → 消失且未上传
   - drop 到 `.topbar`（画布外）→ 提示消失 → 新 image 批注，anchor 在 canvas 内（中心）
   - drop 到 `.ws-left`（左图纸目录）→ 上传成功
   - drop 到 `.side-panel`（右审阅栏）→ 上传成功
   - drop 到 canvas 内指定点 → 新批注 anchor 与落点误差 <2.5px（真实落点保留）
   - 只拖文字（`text/plain`）→ 不出现提示
   - 打开帮助弹窗后 dragenter/dragover/drop → 无提示、不新增（弹窗不误触）
6. lightbox：
   - 点画布缩略图 → `image-lightbox` 可见，`role=dialog` / `aria-modal=true`，标题 = 批注标题，图片已加载、
     src 对应 asset、尺寸 ≤92vw×84vh、焦点在 dialog 内、无横向溢出；截图；关闭按钮关闭
   - 点右栏 `.detail-open-image` → 开；Esc → 关且选中还在（不会连带清空 selection）
   - 再开 → 点遮罩空白 → 关
   - **在画布图片缩略图上按住拖动 42/28** → lightbox 不出现、批注世界坐标被更新保存（拖拽不回归）
   - 390×844 手机：从详情打开 lightbox，图片 ≤92vw×84vh 且完全在视口内、无横向溢出；截图；Esc 关
   - 只读公开分享新 context：点「适应全图」后点图片缩略图 → lightbox 打开 / 关闭；截图
7. console / pageerror 全程 0。

截图：
- `tests/artifacts/paste-01-drop-hint.png`（整页 drop 提示）
- `tests/artifacts/paste-02-after-paste.png`（粘贴后的图片批注 + 详情「查看大图」）
- `tests/artifacts/paste-03-after-image-drag.png`
- `tests/artifacts/lightbox-01-desktop.png`
- `tests/artifacts/lightbox-02-mobile.png`
- `tests/artifacts/lightbox-03-readonly.png`

## 修改 / 新增文件

新增：`src/components/ImageLightbox.tsx`、`tests/paste-lightbox-e2e.mjs`、`design-demos/fixes-paste-lightbox.md`
修改：`src/components/Workspace.tsx`、`src/cad/BoardOverlay.tsx`、`src/graphite.css`、`package.json`
（`test:e2e` 末尾追加 `&& node tests/paste-lightbox-e2e.mjs`）、`design-demos/implementation-notes.md`（链接本文）

## 验证结果（最终改动上）

| 命令 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | ✅ |
| `pnpm build` | ✅ |
| `pnpm test:api` | ✅ 25 pass / 0 fail |
| `pnpm test:e2e` | ✅ EXIT:0，7 个脚本全 PASS：core → accounts → auth-boot → theme → dock → fold → **paste-lightbox** |

原 core 的图片上传、拖动/选中/框选打印，fold 的折叠，dock 的三栏坐标，theme 等 E2E 均保持通过、未删覆盖。

## 取舍 / 遗留

- **粘贴测试用合成 `ClipboardEvent + DataTransfer/File`**（Chrome 支持）并断言 `defaultPrevented` 与真实上传结果；
  合成事件本身不会把文本插入输入框，所以「文本粘贴照旧」以 `defaultPrevented === false` 验证，没有使用系统剪贴板
  （headless 下系统剪贴板不稳定）。
- **拖拽提示是整页 fixed 遮罩**（z-index 60），盖在 topbar/侧栏上但 `pointer-events:none` 不挡拖放；
  toast（z-index 200）、弹窗、大图查看器在其上。拖入时若已有 toast 会同时看到。
- **缩略图点击靠 drag 的 moved 阈值**（3px）来区分「点击」与「拖动」，不使用原生 click；
  因此 pointerdown→up 完全无位移才打开大图；键盘用 Enter/Space；另外提供可见的放大镜按钮作为更稳的入口。
- 图片卡片在整图适配视图下会随 `--card-scale`（约 0.45）缩小，右上角放大镜按钮也随之等比缩小；
  右栏详情里还有 44px 高的「查看大图」按钮作为手机/触屏主入口。
- lightbox 是轻量查看：不支持双指缩放 / 旋转 / 图集切换；视频仍内嵌播放（按需求不做 lightbox）。
- 原「概览太小时只留编号」`--card-visibility` 阈值（ratio < 0.72）未改；进入 / 关闭 lightbox 不改视图或数据。
- 拖拽/粘贴上传是团队成员与客户账号（canAnnotate）可用的编辑入口；只读公开分享（role=view）不启用
  （只读分享可看大图）。
