# 第三方组件与许可说明

本项目整体按 **AGPL-3.0-only** 发布（见 [LICENSE](./LICENSE)）；源码公开在 GitHub，内部部署需要登录。二次开发所依赖的主要开源组件如下。完整许可文本以各 npm 包内 `LICENSE` 文件及上游仓库为准。


> ⚠️ **大图纸查看器的 AGPL 许可提醒（2026-12-20）**：大图纸的矢量查看使用 `@flyfish-dev/cad-viewer`（**AGPL-3.0-only**），它依赖 `dwf-viewer`（AGPL-3.0-only）与 GPL-3.0 的 LibreDWG。包含该查看器的整体组合若通过**网络向用户提供服务**，须按 AGPL-3.0 §13 向用户提供对应源码；**不合适直接闭源商业发布**，除非开源合规或取得商业授权。详见 [`docs/矢量查看器选型与许可证.md`](./docs/矢量查看器选型与许可证.md)。

| 组件 | 版本 | 许可 | 用途 / 上游 |
|---|---|---|---|
| `@flyfish-dev/cad-viewer` | 0.8.5 | **AGPL-3.0-only** | 大图纸的 retained-WebGL 矢量查看器（Worker 解析、空间索引 + 视口裁剪）；[flyfish-dev/cad-viewer](https://github.com/flyfish-dev/cad-viewer) |
| `dwf-viewer` | 0.6.8 | **AGPL-3.0-only** | flyfish 的 DWF/DWFx/XPS 依赖（本应用只用 DXF，但模块仍随之分发） |
| `dxf-parser` | 1.1.2 | MIT | flyfish 的 DXF 解析器 |
| `@mlightcad/shx-parser` | 1.4.6 | MIT | SHX 形/字体解析（flyfish 与 MLightCAD 共用） |
| `@mlightcad/cad-simple-viewer` | 1.8.6 | MIT | 浏览器端 CAD 查看核心；[mlightcad/mlightcad](https://github.com/mlightcad/mlightcad) |
| `@mlightcad/data-model` | 1.16.21 | MIT | DXF/DWG 数据模型、DXF 解析、世界坐标 ↔ 屏幕坐标；同上 |
| `@mlightcad/three-renderer` | 1.8.6 | MIT | Three.js WebGL 渲染；同上 |
| `@mlightcad/cad-svg-plugin` | 1.8.6 | MIT | 官方矢量 SVG 导出，用于生成大图纸的清晰矢量叠层；[mlightcad/mlightcad](https://github.com/mlightcad/mlightcad) |
| `@mlightcad/mtext-parser` / `@mlightcad/mtext-renderer` | 1.5.8 / 0.13.14 | MIT | MTEXT 解析与渲染；同上 |
| `@mlightcad/libredwg-converter` | 3.16.21 | **GPL-3.0** | 仅 DWG 格式的浏览器端解析适配层；基于 [LibreDWG](https://github.com/LibreDWG/libredwg) |
| `three` | 0.186.1 | MIT | WebGL 渲染引擎；[mrdoob/three.js](https://github.com/mrdoob/three.js) |
| `react` / `react-dom` | 19.3.1 | MIT | 界面框架；[facebook/react](https://github.com/facebook/react) |
| `express` / `multer` | 5.3.0 / 2.5.0 | MIT | 本地 Node 服务与上传；[expressjs/express](https://github.com/expressjs/express)、[expressjs/multer](https://github.com/expressjs/multer) |
| `jspdf` | 4.2.1 | MIT | 浏览器端生成 PDF；[parallax/jsPDF](https://github.com/parallax/jsPDF) |
| `pdfjs-dist` | 6.5.438 | Apache-2.0 | 上传 PDF 的逐页栅格渲染（客户端，`src/cad/pdfSource.ts`）；[mozilla/pdf.js](https://github.com/mozilla/pdf.js) |
| `@volcengine/tos-sdk` | 2.9.1 | MIT | 服务端读写火山引擎 TOS 对象存储（`server/tos.mjs`、迁移脚本）；[volcengine/ve-tos-js-sdk](https://github.com/volcengine/ve-tos-js-sdk) |
| `lucide-react` | 1.94.0 | ISC | 界面图标；[lucide-icons/lucide](https://github.com/lucide-icons/lucide) |

开发期依赖（不进入运行时服务）：Vite（MIT）、`@vitejs/plugin-react`（MIT）、TypeScript（Apache-2.0）、`vite-plugin-static-copy`（MIT）、`concurrently`（MIT）、`playwright-core`（Apache-2.0）。

## 许可提醒（重要）

- **DWG 通道是 GPL-3.0**：`@mlightcad/libredwg-converter` 依赖 LibreDWG。本项目整体按 AGPL-3.0-only 开源（与 GPL-3.0 兼容）；如果以后要改成闭源，请先替换此通道，或者：
  1. 只接收 DXF（内置解析器为 MIT，不带该 converter），让设计方另存为 DXF；或
  2. 向 MLightCAD 作者购买其闭源 DWG 解析器并替换注册逻辑（本项目未采购、未验证其效果）。
- **CAD 字体**：MLightCAD 默认通过 `baseUrl` 从 `https://cdn.jsdelivr.net/gh/mlightcad/cad-data@main/` 按需获取字体；该 `cad-data` 仓库的字体/样例并不自动授予再分发权。本项目没有把这些字体或样例打包进交付物。上线到公网前如需离线或稳定加载，请换成你拥有授权的字体镜像，并把 `VITE_CAD_DATA_BASE_URL` 指向它。
- 示例图纸 `demo/tea-bar-sample.dxf`、示例图片与视频由本项目原创生成，不依赖上述未授权素材。DWG 验证时使用的 `canteen.dwg` 只来自上游公开演示地址，未随项目再分发。
- 本文件不是法律意见；涉及商业闭源分发时请让法务复核。
