# 图说 · 设计沟通白板

> 给不会 CAD 的人用的图纸沟通网页：上传 DWG / DXF / PDF / 图片（或先建一块**空白画板**）→ 像看地图一样缩放 → 在图纸上贴图片、视频和便签，告诉设计方“这块我们要什么” → 框一块区域，打印白底彩线的确认图 → 发项目链接给团队或客户在线看明白。

![图说工作台（石墨工作台 · 深色）](./design-demos/shots/impl-workspace-dark-panel.png)

[深色工作台](./design-demos/shots/impl-workspace-dark-panel.png) · [浅色工作台](./design-demos/shots/impl-workspace-light-panel.png) · [项目索引](./design-demos/shots/impl-home-light.png) · [登录](./design-demos/shots/impl-login-dark.png)

## 现在就能打开（飞书 / 客户账号登录 · 源码 AGPL-3.0 公开）

**正式入口就是 `tushuo.spotlightculture.com`（内部团队用飞书登录，合作方用管理员创建的客户账号登录）：**

- **工作台**：https://tushuo.spotlightculture.com/
- **示例项目**（登录后打开；客户账号需管理员分配）：https://tushuo.spotlightculture.com/p/p_8ceb32cd72
- **源代码**：公开在 [https://github.com/feng901108/tushuo](https://github.com/feng901108/tushuo)（AGPL-3.0-only）；登录页 / 帮助里也有「查看源代码」。
- **聚光账户中心 SSO（2026-12-24 已上线，PR #1）**：从 `https://id.spotlightculture.com/account`「我的应用 → 图说」点一次即可进入图说（服务端用一次性票据向主平台兑换身份，再按本地账号映射建立 `tushuo_session`）。冯京 team 账号按飞书 unionId 匹配；金亮、吕庆已开聚光客户统一身份并写入显式 `identityId`，现在也可 SSO。详见 [`docs/公网访问.md`](./docs/公网访问.md) 的 SSO 段。
- **账号功能截图**：[登录页](./demo/screenshot-accounts-login.png) · [管理后台](./demo/screenshot-accounts-admin.png) · [客户首页](./demo/screenshot-accounts-client-home.png) · [客户批注](./demo/screenshot-accounts-client-board.png) · [团队成员](./demo/screenshot-accounts-team.png)
- **多图纸 / 短信 / 分享截图**：[手机验证码登录](./demo/screenshot-multi-login.png) · [项目图纸文件夹](./demo/screenshot-multi-drawings.png) · [分享链接管理](./demo/screenshot-multi-share.png) · [公开只读页](./demo/screenshot-multi-public-share.png)
- **界面主题**：当前界面为「石墨工作台 / Graphite Ops」，右上角与登录页可手动切换深色 / 浅色，选择保存在本机浏览器；首次默认深色。实现记录见 [`design-demos/implementation-notes.md`](./design-demos/implementation-notes.md)。
- 手机 / 平板直接点上面链接即可；首页上传框下面也有「没带图纸？先看一个成品示例」。
- DNS：`tushuo.spotlightculture.com` → A `115.190.209.140`（2026-12-22 从腾讯云 101.43.223.181 迁移到数据中台同机）；HTTPS 证书由 OpenResty 上的 Let's Encrypt 证书（certbot 自动续期）。
- 服务器：与 spotlight 数据中台同一台 `juguang-volc`（115.190.209.140）；容器 `tushuo-app`（127.0.0.1:8790，OpenResty 反代）；部署与重新发布见 [`docs/迁移到数据中台服务器-20261222.md`](./docs/迁移到数据中台服务器-20261222.md)。

> 早期临时借用的 `gongxiao.spotlightculture.com/tushuo/` 路径和 nip.io 备用入口已下线，不再使用。`tushuo.spotlightculture.com` 与 `gongxiao.spotlightculture.com` 共用同一台 Caddy（按域名分流），原有供销社/公众号系统不受影响。

## 先看效果

- **示例项目：邻里茶铺 · 一层平面改造沟通**（5 条批注：入口便签、吧台参考图、座位区参考视频、厨房便签、卡座标记）。
- 公网示例见上面的链接。本机开发服务启动后也可以用 `http://127.0.0.1:8790/p/p_8ceb32cd72?k=3niyG9GuUrdlIPL1yXmcq-X2lqrNhFgLoZ442luRRNE` 打开同一份示例（本地开发模式的编辑令牌）。
- 示例数据保存在 `data/projects/p_8ceb32cd72/`（本机与服务器的 `/opt/tushuo/data/` 各一份）；公网版本从服务器读取。

示例图纸是我们自己写的 `demo/tea-bar-sample.dxf`（257 个实体，带图层、块、家具、门、尺寸、轴网）。参考图与短视频也是原创生成的素材：

| 素材 | 用途 |
|---|---|
| `demo/counter-moodboard.png` | 吧台水磨石台面颜色 / 材质参考 |
| `demo/entrance-moodboard.png` | 入口暖木色门头方向参考 |
| `demo/entrance-light.mp4` | 座位区傍晚灯光感觉的 6 秒动图 |

## 这个程序能做什么

| 你想要的 | 已经实现 |
|---|---|
| 上传图纸 / 快速放大缩小 | 上传 DWG、DXF、**PDF、图片**（PNG/JPG/WEBP/GIF/AVIF）；DWG/DXF 用 WebGL 渲染、保留图层颜色；PDF 用客户端 pdf.js 按页渲染、图片用浏览器解码，二者作为**高清底图**同样可以缩放、批注、保存视图、打印和分享；首页还可以**新建空白画板**，进入后再添加第一张图纸。滚轮缩放；**左键按住空白处拖动平移**；左侧 ＋ / − / 适应全图；手机 / 平板支持单指拖动、双指缩放 |
| 框选要打印的区域 | 点「框选打印」后拖出矩形；只导出框内区域；**白底 + 保留图层颜色**（深色背景不印出来） |
| 像白板一样放图片、视频 | 「图片」「视频」「便签」「标记」「圈画」五种批注，钉在 CAD 世界坐标上；缩放 / 平移时跟着图走；可拖动位置、改标题 / 说明 / 卡片大小 / 颜色；视频自动取一帧做封面；也可把图片 / 视频直接拖进图纸 |
| 圈一块区域并填色 | 侧栏「圈画」→ 选「套索」（自由绕一圈）或「矩形」→ 选四种颜色之一 → 按住鼠标圈出区域，松开即生成半透明色块；右侧可改颜色深浅 5–80%、标题 / 说明、删除；区域以 CAD 世界坐标保存，缩放 / 平移 / 分享 / 刷新 / 打印都对齐；可点色块或编号选中。 |
| 一个项目多张图纸 | 项目就是图纸文件夹：点顶部「图纸 N」查看、切换、添加、删除图纸；每张图纸各自保存批注与上次视图，互不影响。删除图纸会清理该图纸的批注（先确认）；客户按项目（文件夹）授权，自动看到项目里的全部图纸。 |
| 对外分享 / 客户协作 | 团队通过飞书登录，看全部项目；客户用管理员开通的手机号直接登录（2026-12-21 起暂时停用短信验证码），只看到分配项目并可查看、批注。可创建公开只读链接：无密码或有密码、可选 1 天 / 7 天 / 30 天 / 自定义 / 永久有效期，随时删除；手机打开时地图上显示编号标记，点编号看详情。 |
| 打印出来 | 打印预览可切换「包含批注」；支持浏览器打印…（白底、彩色线）、下载 PDF、保存 PNG；整图按 2400px 长边高清输出，含批注时位置、卡片与屏幕一致 |
| 不丢工作 | 编辑自动保存（标题、批注、位置、卡片大小 / 颜色、上次视图）；刷新后恢复；历史视图也会恢复 |

### 操作一览（没有 CAD 术语）

1. **上传**：首页把 `.dwg` / `.dxf` / `.pdf` / 图片拖进上传框，或点击选择文件；也可以点首页的「**新建空白画板**」先建一块没有图纸的项目（名字默认「未命名画板」，进去后可以改），再从空画板的「添加第一张图纸」上传。图纸格式：DWG、DXF、PDF、PNG、JPG、WEBP、GIF、AVIF，单文件最大 300 MB。首次打开 CAD 图纸要加载解析器和字体；本机无头软件渲染下，94KB 示例 DXF 从选文件到可操作约 4.7 秒，2.5MB `canteen.dwg` 约 15.9 秒（DWG 的 WASM 约 7.9 MB，以实际机器/网络为准）；PDF / 图片不加载 CAD 引擎，通常 1–3 秒。
2. **多图纸**：进入项目后点顶部「图纸 N」打开项目图纸列表，可切换、添加（团队）或删除（团队，会确认）；切换图纸不会清掉其他图纸的批注，每张图纸有独立的批注和视图。**多页 PDF** 上传后会按页拆成多张图纸（例如「两层平面.pdf · 第 1/2 页」「第 2/2 页」），每页各自保存批注与上次视图；一份 PDF 的所有页共享同一个 PDF 文件。空项目即使一张图纸都没有也能先创建、改标题、生成分享链接；没有底图时缩放 / 批注 / 打印按钮会禁用，等添加图纸后恢复。
3. **看图**：滚轮放大缩小；按住空白处拖动；左侧三个小按钮：放大 / 缩小 / 适应全图。右上「批注 0」打开侧栏。
4. **贴图 / 圈画**：点侧栏中的「图片 / 视频 / 便签 / 标记」→ 再在图纸上点一下落点。也可以直接 **Ctrl / Cmd+V 粘贴剪贴板图片 / 视频**，或从系统文件管理器把图片 / 视频 **拖到网页工作区任意位置**：落在画布上就贴在落点，落在顶栏 / 图纸目录 / 审阅栏就放在画布中心。图片批注的缩略图或右栏预览可点开「查看大图」。要强调一块范围，点「圈画」→ 选套索 / 矩形和颜色 → 按住鼠标圈出来，松开即填色；按 Esc 取消。
5. **调整**：点图纸上的卡片或编号 → 右侧可以改标题、写给设计方的话、卡片大小、颜色；按住卡片顶部的小把手拖动；「定位到图纸」会把视图移到它身上。
6. **框选打印**：右上「框选打印」→ 在图纸上拖一个框 → 在预览里切换是否包含批注 → 打印… / 下载 PDF / 保存 PNG。
7. **分享 / 客户登录**：团队在右上「分享给客户」创建公开只读链接（可设查看密码和过期时间，可删除）；外部人员无需登录即可查看全部图纸但不能改。需要客户登录后批注，则在管理后台给客户开账号并分配项目；客户在登录页输入已开通的手机号直接登录（2026-12-21 起暂时停用短信验证码）。
8. **出问题**：如果出现「这张图纸没打开」，先点「重新载入」；还是不行就点「换一张图纸」。密码加密的 DWG、损坏文件或极少数 DWG 实体可能无法解析。PDF / 图片在**上传前**就会检查：加密或损坏的 PDF、无法解码的图片会直接给出中文提示，不会创建空项目、也不会留下临时文件；文件扩展名与内容不符（例如把 HTML 改名成 `.pdf`）会被服务端魔数校验拒绝。

### PDF / 图片底图、空白画板与存储位置（2026-12-25）

- **新建空白画板**：首页「新建空白画板」只调用 `POST /api/projects` 创建项目（`drawings: []`），记下本机的 editToken，然后直接进入 `/p/<id>`。默认标题「未命名画板」，在顶部可改。空态直接给出「添加第一张图纸」，接收与首页相同的 DWG / DXF / PDF / 图片。客户账号 / 只读账号仍然不能新建项目（服务端 403 + 前端不显示入口）；「上传文件创建项目」的旧流程不变。
- **图纸格式**：`TYPES_BY_KIND.drawing` 扩展为 `dwg / dxf / pdf / png / jpg / jpeg / webp / gif / avif`。前端 `src/drawingFiles.ts` 统一维护 accept 与文案（`DRAWING_ACCEPT`）；服务端按**扩展名白名单**推导 MIME，并在落盘前读文件头做**魔数校验**（PDF `%PDF-`、PNG / JPEG / GIF / WebP / AVIF 各自签名；DWG/DXF 仍走原解析器校验）。不信任客户端声明的 Content-Type。大小上限仍是 `MAX_UPLOAD_MB=300`。
- **PDF**：作为 `Drawing` 存储原始 PDF 文件（`ext=pdf`、`mime=application/pdf`、`asset.kind=drawing`），客户端 `src/cad/pdfSource.ts` 用 `pdfjs-dist@6.5.438` 把**某一页**渲染到 canvas。多页方案：上传前用 pdf.js 读页数 N，`POST /api/projects/:id/drawings?pages=N` 让服务端把**同一份 asset** 建成 N 张 Drawing（`page: 1..N`，名称追加「· 第 i/N 页」）；每页仍走原有的每图纸批注 / 视图 / 打印 / 删除逻辑。删除其中一页不动文件，最后一页删除时才清理 asset。单页 PDF 不写 `page` 字段（兼容旧结构）；旧客户端不传 `pages` 时按单页处理。
- **图片**：作为 `Drawing` 存储（`asset.kind=drawing`，不是普通批注图片素材）。沿用的格式：PNG、JPG/JPEG、WEBP、GIF、AVIF；世界坐标 = 图片自然像素（y 向上），EXIF 方向按 `createImageBitmap(..., { imageOrientation: 'from-image' })` 处理；GIF 只显示第一帧。PDF 世界坐标 = PDF point（旋转后的页面尺寸）。
- **查看 / 缩放 / 批注 / 打印 / 分享**：新增 `src/cad/rasterEngine.ts`，用一块 `<canvas>` 实现 `AcTrView2d` 被白板用到的那部分接口（`canvas / width / height / internalCamera.zoom / center / worldToScreen / screenToWorld / flyTo / zoomTo / getDrawingExtents / events.viewChanged / events.renderFrame / captureWorldBox` 等），所以 `BoardOverlay`、`RegionDrawLayer`、`PrintSelection`、`installWheelZoom`、上次视图自动保存、框选打印、公开只读分享都原样复用。支持滚轮（指针为中心）、左键拖动平移、双指捏合、适应全图、编辑时自动保存视图。**PDF 放大后**会用 pdf.js 以更高倍率重新渲染当前页（长边上限 6000px），框选打印时也会按打印长边重新渲染，不是 CSS 拉伸；图片则在原始像素内缩放。
- **DWG / DXF 不回归**：`isRasterDrawingExt(drawing.ext)` 先分流 PDF / 图片；其余仍走原来的 MLightCAD（≤4MB 且名称不含「矢量版」）或 flyfish（「矢量版」或 >4MB），阈值没有改，DWG/DXF 也不会被转成 PNG。
- **数据存储位置（2026-12-25 10:01 新要求后的最终形态）**：上传的素材（图纸原件 + 批注图片 / 视频）已改为存入**火山引擎 TOS 对象存储**，不再写 `data/projects/<id>/assets/`。对象 key 固定分层：**`tushuo/projects/<projectId>/assets/<uuid>.<ext>`**（根前缀固定 `tushuo/`，与平台其它项目的 `shared/` 等前缀隔离）。本地 `/opt/tushuo/data` 只保留 `projects/<id>/project.json`、`accounts.json` 与 `tmp/` 上传暂存（以及迁移完成前遗留的本地 assets）。`project.json` 的 asset 记录增加 `storage:'tos'` + `objectKey`。
- **读取仍走原有鉴权**：`/api/projects/:id/assets/:assetId`（编辑 / 只读分享）与 `/api/public/shares/:token/assets/:assetId`（公开只读分享）先鉴权，再由服务端从 TOS 取字节并代理返回；支持 GET / HEAD / Range（206 / 416）、`Content-Disposition: inline`，页面里**不出现裸对象 URL**，即使桶可公开读也不依赖它授权。`TOS_PUBLIC_HOST` 未使用（仅保留平台同名配置兼容）。
- **TOS 配置 / env**：复用平台现有变量 `TOS_BUCKET`、`TOS_REGION`、`TOS_ENDPOINT`、`TOS_INTRANET_ENDPOINT`、`TOS_ACCESS_KEY_ID`、`TOS_SECRET_ACCESS_KEY`、`TOS_PUBLIC_HOST`；也支持 `TUSHUO_TOS_*` 同名别名单独覆盖（如 `TUSHUO_TOS_BUCKET`）。缺 bucket / region / accessKeyId / secretAccessKey 时**回退本地 `data/projects/<id>/assets/`**（仅本地开发 / E2E 使用；生产必须配置 TOS，否则新素材会写本地）。服务端优先走 `TOS_INTRANET_ENDPOINT`（与平台同机内网；没有内网域名时用 `TOS_ENDPOINT`，再否则按 region 推导 `tos-<region>.volces.com`）。**密钥只在运行时从 env 读，绝不写进仓库 / 日志。**
- **删除 / 失败 / 迁移**：删除图纸（按 asset 引用计数，多页 PDF 最后一页才删）与删除项目会尽力删 TOS 对象（404 幂等，失败记日志不影响本地删除）。上传：multer 仍写 `data/tmp/` → 校验 → `putObjectFromFile` → 成功后清 tmp；TOS 上传失败返回 502 且不留对象 / 记录 / tmp；写 `project.json` 失败会回滚刚上传的对象。既有本地素材用 [`scripts/migrate-tushuo-assets-to-tos.mjs`](./scripts/migrate-tushuo-assets-to-tos.mjs) 一次性迁移：默认 dry-run（只列清单），`--apply --verify` 上传 + HEAD/sha256 校验 + 原子更新 `project.json`（自动留 `project.json.before-tos.bak`），`--delete-local` 可选；支持 `--manifest`、`--retries`、`--project`、`--force`。迁移脚本已于 2026-12-25 10:30 对生产 4 个既有素材执行（`--apply --verify` 后 `--delete-local`）；回滚 = 恢复 `project.json.before-tos.bak` + 切回上一版 server/dist（TOS 对象可保留；删除本地前的备份在 `/root/backups/pre-tos-20261225-102845/`）。详见 [`docs/公网访问.md`](./docs/公网访问.md) 的「2026-12-25 TOS」段。

## 本地启动 / 开发

要求 **Node.js ≥ 22.13**（`pdfjs-dist@6.5.438` 的引擎要求；服务端本身只需 Node 22）、**pnpm ≥ 10**（本项目固定 `pnpm@10.33.4`）。

```bash
cd cad-whiteboard
pnpm install
pnpm build
pnpm start
# 打开 http://127.0.0.1:8790
```

开发模式（前端 5173 + API 8790，`/api` 自动代理）：

```bash
pnpm dev
# http://127.0.0.1:5173
```

常用环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `8790` | 服务端口 |
| `HOST` | `127.0.0.1` | 监听地址。局域网试用可设 `0.0.0.0`；公网请放在 HTTPS 反向代理后 |
| `DATA_DIR` | `./data` | 项目 JSON、`accounts.json`、上传临时目录 `tmp/`；**不再保存最终素材**（在 TOS；未配置 TOS 的本地模式才回退 `assets/`） |
| `DIST_DIR` | `./dist` | 前端构建产物目录 |
| `MAX_UPLOAD_MB` | `300` | 单文件上传上限（图纸 / 图片 / 视频都按此限制） |
| `VITE_CAD_DATA_BASE_URL` | jsDelivr 上 `mlightcad/cad-data@main` | MLightCAD 的字体 / 资源 baseUrl，构建时生效；国内 / 离线部署请换成有授权的自托管镜像 |
| `VITE_DEMO_SHARE_PATH` | 页面示例链接，可选 | 首页示例链接路径；可用新公开分享 `/s/sh_…` 或项目入口 `/p/…?k=…`（账号模式仍需登录）；不想要示例可留空后重新 `pnpm build` |
| `CHROME_PATH` | 自动查找 | 仅 E2E 测试用 Chrome 可执行文件路径 |
| `PLATFORM_SSO_EXCHANGE_URL` | 未配置（关闭） | 服务端专用：聚光账户中心一次性 SSO 兑换地址（如 `https://id.spotlightculture.com/api/account/sso/exchange`）；不写进前端 `.env`。见 [`docs/公网访问.md`](./docs/公网访问.md) 的 SSO 段 |
| `TOS_BUCKET` / `TOS_REGION` / `TOS_ACCESS_KEY_ID` / `TOS_SECRET_ACCESS_KEY` | 未配置（本地回退） | **生产必须配置**：启用 TOS 素材存储（与平台同名 env）。缺任意一项会回退本地 `assets/`（仅开发 / 测试）。密钥不要进仓库 / 日志 |
| `TOS_ENDPOINT` / `TOS_INTRANET_ENDPOINT` | 留空按 region | 可选：TOS endpoint（可带/不带协议）；服务端优先用 `TOS_INTRANET_ENDPOINT`（同机内网），否则 `TOS_ENDPOINT`，再否则 `tos-<region>.volces.com` |
| `TOS_PUBLIC_HOST` | 留空 | 可选；平台同名配置，本服务读取但不使用（素材只经鉴权 API 代理，不拼公开 URL） |
| `TUSHUO_TOS_*` | — | 可选：图说自己的同名别名（`TUSHUO_TOS_BUCKET` / `TUSHUO_TOS_REGION` / `TUSHUO_TOS_ENDPOINT` / `TUSHUO_TOS_INTRANET_ENDPOINT` / `TUSHUO_TOS_ACCESS_KEY_ID` / `TUSHUO_TOS_SECRET_ACCESS_KEY` / `TUSHUO_TOS_PUBLIC_HOST`），优先于平台同名变量；`TUSHUO_TOS_FORCE_PATH_STYLE=1` 仅本地 fake TOS 测试用 |

> `.env` 会被 Vite 读取并在构建时写入前端；改过 `.env` 后要重新 `pnpm build`。

如果要把前端挂在域名子路径（早期过渡部署曾用过 `/tushuo/`，现公网走根路径），用 `./scripts/build-path.sh /tushuo/` 生成 `dist-path/`；它会把 Vite `base`、API 前缀、worker 路径和示例链接一起改成带前缀的版本。根路径部署照旧用 `pnpm build`。

## 二次开发：站在什么上面

我们没有从零写 CAD 解析或 WebGL 渲染。直接底座是 **[MLightCAD](https://github.com/mlightcad/mlightcad)**（2026-12-19 查询：1,367★，MIT 核心，最近提交 2026-12-18），使用 `@mlightcad/cad-simple-viewer@1.8.6`（MIT）+ 仅 DWG 用的 `@mlightcad/libredwg-converter@3.16.21`（**GPL-3.0**，基于 LibreDWG）。

| 候选 | 许可 / 维护 | 结论 |
|---|---|---|
| **mlightcad** | 核心 MIT；DWG 可选 GPL-3.0；1,367★；活跃 | **主底座**。浏览器端 DWG/DXF、图层颜色、文字、WebGL 批量渲染、世界 ↔ 屏幕坐标、`AcTrView2d` 相机事件、按世界包围盒白底导出 PNG 都已具备；本次真实跑通 DXF 与 4 个 DWG |
| [vagran/dxf-viewer](https://github.com/vagran/dxf-viewer) | MPL-2.0；600★；活跃 | 只支持 DXF，无 DWG；同一份 `block-color.dxf` 的块内图层颜色丢失、文字需自己配字体、无选区打印 API，只能做备选 |
| [three-dxf](https://github.com/gdsestimating/three-dxf) | MIT；645★；最后发版 2021 | 只是薄渲染封装；无 worker / 坐标 API / 图层切换；不推荐 |
| [libredwg-web](https://github.com/mlightcad/libredwg-web) | GPL-3.0；92★ | mlightcad 的 DWG 通道底层依赖 |

> 更完整的调研（星标 / 下载量 / 许可证 / API 差异 / 实测耗时 / 证据与链接）在 [`docs/开源选型调研.md`](./docs/开源选型调研.md)。调研在正式工程外做临时验证，正式实现把版本 pin 在 1.8.6 一组（1.8.8 当时也已出，但该组已跑通全部测试，不冒进升级）。

**我们在底座上补的产品层：**

- 用 React + 自绘 UI 替代默认 CAD 工具栏（隐藏命令行、ViewBox、工具条等），让小白看到的是“上传 / 批注 / 打印 / 分享”。
- 叠加 `BoardOverlay`：批注保存 CAD 世界坐标（`x, y`），用 `worldToScreen` 同步到屏幕；用 `screenToWorld` 落点。左键拖动平移、拖动批注、缩放后，锚点实测误差 < 2.5px。
- 把 `view.backgroundColor = 0xffffff` 用起来，让 ACI-7 自动反转为深色、彩色图层保留；全程白底显示。
- 框选屏幕 → 世界矩形（`AcGeBox2d`）→ `AcApRasterImageConvertor('png').captureToDataUrl(box, 2400)` → 自己写的 canvas 合成器把批注也画到白底图上（图片、视频封面、便签、标记都按屏幕同样几何缩放）。
- 自己处理“程序化 `zoomTo` / `flyTo` 不派发 `viewChanged`”这个坑：在渲染帧里抽样比较相机包围盒，检测到变化才去防抖保存；否则不会误以为交互都触发事件。
- 自建轻量后端：项目 JSON + 素材落盘、原子写、项目级写锁、Range 视频流、生产静态 + SPA 回退。已有账号体系：内部团队走飞书登录、客户用管理员从 `/admin` 开的账号登录；客户账号只能访问被分配的项目并批注。开发模式仍保留原来的编辑 / 只读双令牌。
- 用自定义的 `PrintModal` / `ShareModal` / `HelpModal` 和移动端编号标记，把上游的桌面 CAD 工具感改造成面向设计沟通的消费级界面。

## 测试与验收

前置：`pnpm build` 已成功；E2E 需要本机 Chrome（或 `CHROME_PATH`）。

```bash
cd cad-whiteboard
pnpm test:api          # node --test：API + 账号 + SSO
pnpm test:e2e          # 核心流程 + 账号 + 主题 + 折叠 + 粘贴 + raster-e2e
pnpm test:raster-e2e   # 只跑本轮 PDF / 图片 / 空画板 E2E
```

**历史结果（2026-12-20，macOS，Node 22.22.3）：**

- `pnpm test:api`：**25 tests / 25 pass / 0 fail**（2026-12-21，`tests/api.test.mjs` + `tests/accounts.test.mjs`）。覆盖原有令牌 / 上传 / Range / 并发 / 持久化，以及多图纸增删 / 按图纸保存 / 旧单图纸迁移、公开分享（无密码 / 有密码 / 过期 / 删除 / 公开素材）、客户手机号直登、手机验证码发送与登录、客户权限、飞书 OAuth、`feishu.json` 配置回归。
- `pnpm test:accounts-e2e`：真实浏览器走通登录页 → 管理员应急登录 → 后台新建客户并分配项目 → 客户用手机号直登看项目 / 加便签 / 切换两张图纸 / 不能进后台 → 飞书 mock OAuth 首次登录成为普通成员 → 管理员设团队成员为管理员 → 管理员添加并删除图纸 → 创建公开只读链接（无密码 / 有密码）→ 外部浏览器验证只读页 → 删除分享链接 → 删除项目并清理客户授权。截图在 `tests/artifacts/auth-*.png`。
- `pnpm test:e2e`：**通过**（核心 E2E 走未配置登录的开发模式，仍能回归旧的编辑 / 只读令牌流程）。真实浏览器从首页上传 `demo/tea-bar-sample.dxf`，走通滚轮缩放、左键平移、自动保存视图、添加便签 / 图片 / 视频 / 标记、改大小 / 颜色、拖动锚点并验证屏幕位移、刷新恢复、框选打印、批注开关、下载 PDF / PNG、打印 iframe、改项目名、创建公开只读链接、只读桌面页（禁止拖动、可取消打印）、390×844 手机只读页（无横向溢出、编号标记、打开详情）。
- **石墨工作台双主题回归（2026-12-21）**：`pnpm test:e2e` 当时为 core → accounts → auth-boot → theme → dock → fold 六组，全部 PASS；auth-boot 覆认证状态返回前不得出现登录页；fold 覆盖全部展开/收起、单条开合、刷新与切换图纸持久、手机 / 只读分享。2026-12-25 起 `pnpm test:e2e` 追加 paste-lightbox 与 raster-e2e，共八组。
- **2026-12-25 增量（PR #2，已合并 `47d617d`，10:30 已上线）**：`pnpm test:api` **43 tests / 43 pass / 0 fail**（PDF / 图片魔数、多页拆分与共享 asset、按引用清理、pages 参数校验 + `tests/storage.test.mjs` 7 例：假 TOS 上的上传 / 读取 / Range / HEAD / 删除 / 失败回滚 / 多页共享 / 迁移脚本 dry-run → apply → verify → delete-local）；`pnpm build` 通过；`node tests/raster-e2e.mjs` **PASS**（空画板 → 图片 → 缩放 / 平移 / 视图保存 → 便签 → 框选打印 2400px → 刷新恢复 → 2 页 PDF 共享 asset / 切页 / 每页批注隔离 / 打印 → 公开只读分享 → 首页单页 PDF → 损坏 PDF / 图片不建项目 → DXF 旧路径冒烟 → 390×844 手机无溢出）。证据：`tests/artifacts/raster-*.png`。原有的 core / accounts / auth-boot / theme / dock / fold / paste-lightbox E2E 全部重跑通过。TOS 测试用 `tests/fake-tos.mjs` 的本地假 HTTP 服务，**不连任何真实对象存储**。
- E2E 的本次打印选区：**2400×1435**，含 4 条批注时白像素占比 **80.7%**，关闭批注后 **98.1%**，彩色线条 4 千+ 像素 —— 证明“白底 + 彩线”并验证批注确被合成 / 关闭。
- 另做过的 DWG 真实冒烟：用上游公开演示 `canteen.dwg`（2.5 MB，AutoCAD 2007/2008/2009 格式）在本应用走通上传 → 白色画布 → 彩色图层 → 添加批注；上游调研另实测了 4 个 DWG（81KB–2.6MB）均可在浏览器打开。**该样例未随项目分发**。
- 截图证据在 `tests/artifacts/`（由 E2E 自动生成）；示例项目的最终截图在 `demo/`。

更完整的证据与限制见 [`docs/验收记录.md`](./docs/验收记录.md)。

## 已知限制与上线前要决定的事

1. **公网入口已上线 `tushuo.spotlightculture.com`**：腾讯云 DNSPod A 记录 + Caddy 自动 HTTPS 证书已生效，运行在腾讯云服务器 101.43.223.181 / 容器 `tushuo-app`。手机可直接打开并上传；部署、容器、备份与重新发布步骤见 [`docs/公网访问.md`](./docs/公网访问.md)。
2. **账号与登录**：内部团队用飞书登录；管理员在 `/admin` 给合作方开客户账号并分配项目。客户在登录页输入**管理员开通的手机号**即可直接登录（2026-12-21 起暂时停用短信验证码；短信签名报备失效），登录后只能看到分配的项目，可查看并批注（便签 / 图片 / 视频 / 圈画），不能新建项目、改项目名、换图纸或进后台。旧 `server/access.json` 保留为「管理员应急入口」；`data/accounts.json`（0600）保存团队、客户、手机号和分配关系。`server/sms.json`（0600）保存腾讯云短信配置（现已停用短信登录，保留待签名重新报备）。未配置 `server/access.json` 时是开发模式（无登录、延续旧令牌）。账号模式里会话 Cookie 为 HttpOnly / SameSite=Lax / HTTPS Secure，默认 14 天；停用、重置密码、删除账号会让旧会话立即失效。详见 [`docs/账号与权限.md`](./docs/账号与权限.md)。
3. **编辑凭据丢失时可恢复**：账号模式下团队登录后可直接在「全部项目」里打开；开发模式 / 旧书签可在 `data/projects/<id>/project.json` 找到 `editToken`，打开 `https://tushuo.spotlightculture.com/p/<id>?k=<editToken>`。账号模式下 API 不再用项目令牌授权，令牌只保留开发模式和兼容用途；旧 `/s/p_…?k=shareToken` 链接已失效，统一改用新的 `/s/sh_…` 公开只读分享链接。
4. **CAD 只读**，不编辑实体。未接入图层面板（上游有，但不在本次需求内）。DWG 兼容性取决于 LibreDWG，密码 / 损坏文件、部分冷门实体会失败；遇到时另存 DXF 或换图。
5. **打印导出的 PDF 是栅格 PDF**（把 2400px 白底彩线截图放进 A4）。如果以后要矢量 PDF / CAD 原生打印，可以接 MLightCAD 的 PDF/SVG 插件或另做导出，本轮未接。**上传的 PDF** 也只是用 pdf.js 逐页渲染成高清位图底图：能从 1 页拆成 N 张图纸，但不保留 PDF 文字可选中 / 图层 / 矢量放大，也不做 OCR；加密 PDF 会被拒绝。
6. **字体外部依赖**：默认从 jsDelivr 的 `mlightcad/cad-data` 按需取字体。国内网络 / 离线部署请设置 `VITE_CAD_DATA_BASE_URL` 指向已获授权的自托管字体；否则个别文字可能慢或回退成缺字。样例图纸用英文标签，不依赖中文字体。
7. **整体许可是 AGPL-3.0-only**：源码公开在 GitHub；包含 `@flyfish-dev/cad-viewer` 等 AGPL 组件后，本项目整体按 AGPL-3.0-only 提供。内部部署需要登录，但登录用户同样是网络使用者——公开源码仓库即是源码提供渠道。如果以后要闭源分发，需要先替换查看器 / DWG 通道或购买相应授权；见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)。
8. **手机**上为了不让卡片盖满窄屏，地图只显示编号圆点；点编号或「批注 N」在侧栏看完整图片 / 视频 / 说明。桌面 / 平板 ≥ 761px 才直接显示带内容的卡片。屏幕小到 390px 已实测无横向溢出，但 Safari / iOS 未做真机验证；本轮在 Chrome + Playwright 的移动模拟下验证。
9. **上传与容量**：默认单文件 300 MB；一个项目最多 40 张图纸、批注最多 500 条；视频浏览器解码取决于设备（MP4/H.264 最稳，WebM、MOV 看系统支持）。超大文件（>10MB）性能未做压力测试；PDF / 图片在电脑与手机 Chrome 上验证，Safari 的 pdf.js / AVIF 支持未做真机验证。PDF 多页受 40 张图纸上限限制，超过会提示先拆分。
10. 打开图纸默认从外部 CDN 取字体；网络不可用时页面仍可看线稿，但个别文字可能缺失。
11. **大图纸最终方案：flyfish-dev/cad-viewer 矢量渲染（有 AGPL 许可提醒）**。4.59MB 的《总平面26-12-18》原 DWG 有 59,537 个实体（DGX 等高线层 40,814 个）；用 MLightCAD 加载会占约 1.2GB，在 M3 Max 上卡死。现在两个用户项目改用 `总平面26-12-18 · 矢量版.dxf`（由原 DWG 转换出的 27MB DXF），由 `@flyfish-dev/cad-viewer` 0.8.5 的保留式 WebGL 渲染器显示（DWG/DXF 的 Worker 解析、GPU 图元批处理、空间索引 + 视口裁剪）：
    - 本机 27MB DXF 基准：**4.05 秒**加载，166,583 实体 / **604,939 图元**，WebGL，GPU buffer 14.5MB。公网（asset MIME 改为 text/plain 后可 gzip，3.2MB 传输）首屏约 **10.5 秒**，JS 堆约 0.2–0.4GB，无崩溃。
    - 放大是**真矢量**，不会像 4200/8400 底图那样发虚；默认视图用专门的“主图框”适配（flyfish 的原始 bounds 包含少数远距离测绘点，直接 auto-fit 会把主图缩成一点）。
    - 批注交互沿用上一轮：卡片随缩放缩放（总览约 0.45×，缩小到总览以下只显示编号）、整张卡片可拖、点卡片不误触背景、滚轮以指针为中心且更平滑。
    - 原 DWG 备份在服务器 `/opt/tushuo/backups/`；旧的高清底图 PNG 资产仍在项目里但已不被当前 drawing 引用。`drawing.name` 包含 `矢量版` 或文件大于 4MB 时走 flyfish（主图框适配仅对「矢量版」项目启用；其它大图先用自动适配）；其余图纸（demo 等）仍走原来的 MLightCAD，E2E 回归通过。
    - ⚠️ **许可证**：`@flyfish-dev/cad-viewer` 为 **AGPL-3.0-only**（`dwf-viewer` 也是 AGPL-3.0-only，`libredwg-web` GPL-3.0，`dxf-parser`/`shx-parser` MIT）。如果这是**闭源商业网络服务**，AGPL §13 会要求向远程用户提供对应源码；不适合直接商业闭源发布（除非开源合规或取得商业授权）。另一个候选 CADCraft 是 MIT OR Apache-2.0（acadrust MPL-2.0），但它是早期完整 Rust CAD 应用、不是可嵌入的 JS 查看组件，本轮未接入。完整对比见 [`docs/矢量查看器选型与许可证.md`](./docs/矢量查看器选型与许可证.md)、实施记录见 [`docs/验收记录.md`](./docs/验收记录.md) §11。

## 目录结构

```
cad-whiteboard/
  src/                      React 前端
    cad/engine.ts           MLightCAD 启动 / 打开 / 视图 / 白底裁剪
    cad/flyfishEngine.ts    大图纸的 flyfish WebGL 矢量查看适配器
    cad/rasterEngine.ts     PDF 页 / 图片的轻量 canvas 查看器（AcTrView2d 子集）
    cad/pdfSource.ts        pdf.js 打开页 / 按倍率渲染 / 页数读取
    drawingFiles.ts         图纸格式白名单、accept、上传前 PDF / 图片检查
    cad/RegionDrawLayer.tsx 圈画区域：套索 / 矩形 + 颜色 + 实时预览
    cad/BoardOverlay.tsx    世界坐标锚定的图片 / 视频 / 便签 / 标记
    components/             Home、Workspace、AdminPage、PublicSharePage、PrintSelection、Modals…
    print.ts                白底彩线 + 批注合成、下载 / 打印
    api.ts / types.ts       前端 API、数据结构（多图纸 / 分享 / 账号）
  public/wasm/              flyfish 的 DWG worker / LibreDWG WASM（大图专用）
  server/index.mjs           Node + Express API、账号 / 飞书 / 短信 OAuth、公开分享、多图纸、落盘、静态服务
  server/tos.mjs             火山 TOS 适配：tushuo/ 前缀 key、上传 / HEAD / 流读取 / 删除 / Range 解析
  scripts/migrate-tushuo-assets-to-tos.mjs  本地 assets → TOS 一次性迁移（默认 dry-run）
  src/auth.tsx              登录态 Context（authEnabled / account / feishuEnabled）
  src/components/AdminPage.tsx  管理员后台：客户开号、分配项目、团队成员角色
  tests/api.test.mjs        API 测试（node:test）
  tests/accounts.test.mjs   账号 / 客户权限 / 飞书 OAuth / 短信 / 公开分享 API 测试
  tests/accounts-e2e.mjs    账号、短信、图纸、分享、删除浏览器测试（mock 飞书 + 短信）
  tests/e2e.mjs             浏览器端到端测试
  tests/raster-e2e.mjs      本轮 PDF / 图片 / 空画板 E2E
  tests/storage.test.mjs    TOS 上传 / 读取 / 删除 / 失败回滚 / 迁移脚本测试
  tests/fake-tos.mjs        本地假 TOS HTTP 服务（只用于测试）
  tests/fixtures/plan-*.pdf 本轮 E2E 的 1 页 / 2 页 PDF 样例（jspdf 生成）
  demo/                     原创示例图纸、参考图、短视频、示例截图与只读分享信息
  dist/                     根路径构建（当前服务器使用的就是它）
  dist-path/                可选：/tushuo/ 子路径构建（由 build-path.sh 重建；当前线上未使用）
  docs/                     开源选型调研、验收记录、公网访问与上线部署
  scripts/make-sample-drawing.py   重新生成示例 DXF（需 ezdxf）
  scripts/make-demo-assets.mjs     重新生成示例参考图（需 Chrome）
  scripts/migrate-multi-drawing.mjs  旧单图纸 project.json → 多图纸 schema v2
  data/                     运行时数据（被 .gitignore 忽略；交付目录中带有示例项目）
  .env                      示例链接和字体 URL 的可选配置
```

重新生成示例 DXF（可选）：

```bash
python3 -m pip install ezdxf
python3 scripts/make-sample-drawing.py
```

## 登录与客户账号

生产环境有两类正常登录方式和一个人工应急入口：

- **内部团队 · 飞书登录**：复用现在中台 / 官网导航的飞书应用 `cli_aaa7d51466781cbb`。需要飞书开放平台「安全设置 → 重定向 URL」里有 `https://tushuo.spotlightculture.com/api/auth/feishu/callback`。配置放在 `server/feishu.json`（0600，不入库）：`appId` / `appSecret` / `redirectUri` / `apiBase` / 可选 `tenantKey`。团队首次飞书登录会自动建立 `member` 账号、看到全部项目；由管理员在「团队成员」里设为 `admin` 后才能进客户管理后台。
- **合作方 · 客户账号**：管理员用管理员登录 → 首页「管理后台」→「新建客户账号」→ 填客户名称、手机号、登录名、可选初始密码并勾选可访问项目。客户在登录页只填**手机号**登录（2026-12-21 起：短信签名被运营商清理、报备失效，验证码登录暂时停用；输入已开通的手机号直接签发会话）；登录名 + 密码仍可走管理员应急入口的账号密码表单。客户只看到分配项目，可以查看和批注，不能换图纸 / 改项目名 / 进后台。可停用、重置密码、重新分配、删除。
- **短信通道（暂时停用）**：配置放 `server/sms.json`（0600，不入库）：`secretId` / `secretKey` / `region` / `sdkAppId` / `signName` / `templateId`。2026-12-21 腾讯云反馈：签名长期未下发被运营商清理、报备失效，需重新报备（7–15 个工作日）。登录页已改为**手机号直登**；`/api/auth/sms/*` 接口保留，恢复报备后再启用。
- **管理员应急入口**：旧 `server/access.json`（`scripts/set-access-password.mjs` 生成，已 gitignore）不再是唯一门禁，而是登录页底部的「管理员应急入口」。首次配置后，建议管理员先用它登录，再把飞书同事设为管理员。生成 / 重置：

```bash
cd cad-whiteboard
TUSHUO_ACCESS_PASSWORD='请换成足够长的密码' node scripts/set-access-password.mjs --username tushuo --days 14
# 部署时放到服务器的 /opt/tushuo/server/access.json（0600），然后 docker restart tushuo-app
```

- `data/accounts.json`（0600）在启用账号系统后自动创建，保存团队账号、客户账号、密码哈希、项目分配与 `sessionVersion`，随后跟着 `data/` 一起备份。不要提交或公开。
- 未配置 `server/access.json`、账号文件也不存在时是本地开发模式：不需要登录，继续使用旧编辑 / 只读令牌，方便原有 E2E。**正式上线必须配置**。
- 账号模式：除 `/api/health` 和 `/api/auth/*` 外，`/api` 全部要求 HttpOnly 会话 Cookie（SameSite=Lax，HTTPS 下 Secure）。飞书 OAuth 使用一次性 HMAC state + nonce Cookie，10 分钟有效。
- 详细权限矩阵、接口与运维说明见 [`docs/账号与权限.md`](./docs/账号与权限.md)。

## 多图纸与外部分享

- 每个项目是**图纸文件夹**：`drawings[]` 每张图纸有自己的 `id`、`view`（上次视图）；每条 `item` 用 `drawingId` 归属图纸。添加图纸不清空已有图纸和批注；删除图纸只清理该图纸的批注和图纸文件。团队可添加 / 删除，客户只能在项目内切换和批注。
- 项目列表 / 授权仍以**项目**为单位：给客户分配项目后，客户能看到项目里的全部图纸；项目删除会撤销客户授权，并删掉项目里的图纸、批注和分享链接。
- **公开只读分享**：顶部「分享给客户」→ 创建 `/s/sh_…` 链接；可设查看密码（scrypt 存储）、有效期（1 / 7 / 30 天、自定义或永久）与名称；可随时删除。访问无需登录，可看全部图纸、缩放、切换、打印，不能修改；带密码的链接用 `HttpOnly` 解锁 Cookie（12 小时，且不超过链接过期时间）。旧 `/s/p_…?k=…` 链接全部失效。

## 许可

本项目整体按 **AGPL-3.0-only** 提供，完整许可文本见 [`LICENSE`](./LICENSE)。源码公开在 [https://github.com/feng901108/tushuo](https://github.com/feng901108/tushuo)。登录页与「使用说明」里的「查看源代码」链接由构建期环境变量 `VITE_SOURCE_URL` 提供。

上游组件许可与商业授权边界见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)、[`docs/矢量查看器选型与许可证.md`](./docs/矢量查看器选型与许可证.md)。二次开发来源与致谢：MLightCAD（MIT）与其 `cad-simple-viewer-example`（MIT，worker 复制方式与创建实例的接线参考了该示例）。
