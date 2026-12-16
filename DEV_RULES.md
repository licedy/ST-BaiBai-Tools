# 柏宝箱（TauriTavern 适配维护版）开发总规则（DEV_RULES.md）

本文件为本仓库长期二次开发、多窗口接力维护的唯一开发准则。所有代码改动、构建发布与版本记录均须严格遵守以下规范。

---

## 1. 架构、运行环境与构建规范

### 1.1 目标运行环境
- 本项目是 **SillyTavern / TauriTavern 原生第三方前端扩展插件**（扩展名：`柏宝箱`，配置键：`extension_settings.baiBaiToolkit`）。
- 所有新增与修改的功能必须同时兼容 **TauriTavern 桌面端与移动端 WebView 环境**（含触控交互、软键盘弹出、后台切回、Shadow DOM 隔离等）。
- **严格保持纯前端架构**：严禁依赖仅限原版 SillyTavern Node 后端的私有接口或第三方服务端插件（如原版「柏宝库」`/api/plugins/baibaoku/*`、Gzip 聊天保存压缩等已剥离逻辑）；宿主模块统一通过 `@sillytavern/*` 别名引用，运行时由浏览器按相对路径加载。

### 1.2 仓库结构保护
- 严格保持仓库原有的 SillyTavern 扩展插件结构与目录层级：
  - 扩展清单：`manifest.json`
  - 源码目录：`src/`（`src/index.js`、`src/settings.html`、`src/floorManager.js`、`src/floorDirectory.js`、`src/chat/`、`src/preset/`、`src/worldinfo/`、`src/features/`、`src/pen/`、`src/vendor/`）
  - 静态资源：`video/`（内置提示音音频）
  - 构建与工具脚本：`vite.config.mjs`、`tsconfig.json`、`eslint.config.mjs`、`scripts/`
  - 编译产物：`bundle/index.js`、`bundle/index.css`（因 AI Studio 推送 GitHub 默认忽略 `dist/` 目录，本仓库统一输出到 `bundle/` 以确保每次推送自动携带最新成品）
  - 预览区静态发布页：`preview/index.html`（经用户确认保留，仅用于 Vite `serve` 预览区展示信息以避免报错，不参与 `npm run build` 打包，也不影响插件在酒馆内的加载与运行）
- **严禁**将本插件改造成独立 SPA/网页应用；**严禁**擅自新增无关的后端代理脚本或独立入口文件（如 `server.js`、`server.ts`、根目录 `index.html` 等）；**严禁**破坏现有目录层级或把已拆分好的子模块重新堆回单个巨型文件。
- 根目录遗留的旧版未编译文件（`bootstrap.js`、`index.js`、`chatOptimizations.js`、`presetOptimizations.js`、`worldInfoPageOptimization.js`、`saveGenerateDisplay.js`、`settings.html`、`vendor/`）不再参与构建与运行，维护时切勿误改或重新引用。

### 1.3 模块拆分与编译构建规则
- 所有实际生效的业务源码均位于 `src/` 下，按功能域拆分至 `src/chat/`、`src/preset/`、`src/worldinfo/`、`src/features/`、`src/pen/`，各领域通过各自的 `index.js`（或 `src/pen/index.ts`）对外导出，并在 `src/index.js` 与 `src/features/settingsPanel.js` 完成装配。
- `manifest.json` 的 `"js"` 字段固定指向构建产物 `bundle/index.js?ver=<版本号>`；内置柏宝砚样式由 `bundle/index.css` 经 Shadow Root 按需加载。
- **每次修改 `src/` 下任意源码后，必须执行完整构建并校验**：
  1. `npm run build`（自动先执行 `prebuild` 即 `node scripts/sync-version.mjs` 同步版本号到 `manifest.json`，再通过 Vite 编译输出最新的 `bundle/index.js` 与 `bundle/index.css`）
  2. 根据改动范围执行对应的静态检查与测试：
     - 修改 JS 源码：`npx eslint src`
     - 修改 `src/pen/`（Vue/TS）：`npm run typecheck:pen` 与 `npm run test:pen`
     - 修改黑名单重试逻辑：`npm run test:generate-retry`
     - 修改预设搜索逻辑：`npm run test:preset-search`
  3. 确认 `bundle/index.js`（及涉及 `src/pen/` 样式时的 `bundle/index.css`）已随本次源码同步更新后再交付提交。

---

## 2. 最小化修改与已有功能保护原则

### 2.1 最小化局部改动原则
- 每次只针对明确提出的需求或 Bug 做**最小化、精准的局部修改**。
- **禁止**顺手重构无关模块、调整未提及的设置面板布局或更改现有默认开关值。
- **严禁**在任何代码文件中使用 `// ...其余代码省略`、`/* 省略 */` 等占位符截断或删减已有实现。
- 新增功能开关时应默认提供清晰回退路径，并在 `src/features/state.js` 的 `defaultSettings`、`src/settings.html` 与对应设置绑定模块中保持一致。

### 2.2 已有核心功能保护清单
以下模块为当前仓库已完备落地的核心功能，**未经明确允许，严禁删减、禁用或破坏其中任何一项**：

1. **顶层装配与设置体系**
   - `src/index.js`、`src/settings.html`、`src/features/settingsPanel.js`、`src/features/state.js`、`src/features/constants.js`、`src/features/util.js`
2. **聊天优化（`src/chat/`）**
   - `longChatRender.js`：长聊天 DOM 渲染优化（`content-visibility` + 高度占位缓存）
   - `settingsBind.js`：减少初始加载楼层数（最多 10 层）及聊天设置绑定
   - `welcomeRecent.js`：主页最近聊天直达目标聊天文件
   - `chatList.js`：管理聊天文件滚动优化与弹窗关闭后 DOM 清理
   - `completionScroll.js`：生成完成后自动定位新消息至聊天区中部
   - `completionSound.js`（配合 `video/*.mp3`）：消息完成提示音（内置 / URL / 本地 IndexedDB 音频、试听、音量、移动端静音保活）
   - `deleteEditFlow.js`：删楼后快速编辑与发送前自动提交
   - `editBottomActions.js`：编辑楼层底部增加确认/取消按钮
   - `tripleClickEdit.js`：双击 / 三击消息气泡快速编辑（互斥）
   - `mobileKeyboard.js`：移动端禁止输入法自动弹出、编辑楼层时禁用自动滚动补偿
   - `streamingRegexDefer.js`：流式生成时跳过含代码块的美化正则，结束后完整渲染
   - `keyboardScanReduction.js`：纯前端短路聊天区 DOM 变化触发的重复键盘焦点扫描
3. **楼层管理器与内置柏宝砚**
   - `src/floorManager.js`：新版楼层管理器开关调度与独立版柏宝砚（`ST-BaiBai-Pen` / `ST-BaiBai-Inkwell`）冲突避让
   - `src/floorDirectory.js`：旧版楼层管理器弹窗及魔法棒「楼层管理器」入口注入
   - `src/pen/`（配合 `src/vendor/snapdom.js`）：内置柏宝砚（Vue 3 + TS + Shadow DOM，支持楼层筛选分页、隐藏/删除/长截图、手动改楼、AI 标注改写、正则与思考标签折叠、编辑区 AI 改写按钮、可拖动贴边悬浮球）
4. **预设优化（`src/preset/`）**
   - `vueList.js`、`vueModel.js`、`vueRender.js`、`vueDrag.js`、`groupState.js`、`favorites.js`、`globalLibrary.js`、`listActions.js`、`search.js`：Vue 预设列表与分组管理、条目收藏镜像、搜索与范围选择、编辑按钮收进菜单选项
   - `dragCustom.js`：预设条目自定义拖拽优化与移动端整条长按拖拽
   - `interfaceCollapse.js`：OpenAI 预设界面折叠（并与 `SillyTavern-Layout` 兼容让位）
   - `switchFast.js`、`saveToggle.js`、`pendingChanges.js`、`scroll.js`：切换预设快速刷新、条目局部快速开关/保存、保存条目后自动保存预设、滚动绘制隔离
   - `codeMirror.js`：预设内容 CodeMirror 6 编辑器
   - `autoBackup.js`：OpenAI 预设重命名期间的保存门控追踪（Rename Save Gate）
   - `tokenizer.js`：Prompt Manager 延迟/按需 Token 统计刷新队列
5. **世界书优化（`src/worldinfo/`）**
   - `drawer.js`、`lazySelect2.js`、`characterFilter.js`、`entryVisibility.js`、`scrollPatch.js`、`pageCore.js`、`editorSelect.js`、`globalSelector.js`：原版世界书抽屉展开优化、延迟 Select2 与角色过滤、离屏跳过渲染
   - `vueList.js`、`mobileLayout.js`、`mobileLayoutStyle.js`：Vue 世界书新布局与移动端轻量展开动画
   - `searchReplace.js`：世界书新布局折叠式批量查找替换工具
6. **通用增强与稳定性防护（`src/features/`）**
   - `regexVue.js`、`regexQuickOps.js`、`regexGroups.js`、`regexGroupOps.js`、`regexEditor.js`、`regexImport.js`、`regexNative.js`、`regexPending.js`：正则 Vue 分组管理器（局部更新、分组拖拽、批量操作、预设正则分组导入导出、延迟保存 flush）
   - `customCss.js`、`theme.js`：自定义 CSS CodeMirror 6 编辑器、Shadow Property 切换美化优化与主题切换重排防护
   - `descEditor.js`：角色描述 CodeMirror 6 编辑器
   - `characterList.js`：角色列表 / Persona / 欢迎页头像缩略图懒加载 + 角色搜索拼音输入防抖
   - `generationLifecycle.js`、`generateRequest.js`、`generateRetry.js`、`generateBlacklistRetry.js`：生成失败自动重试与黑名单命中自动重试（支持普通文本与 `/正则/标志`，共用最大重试次数）
   - `reloadGuard.js`：缓解酒馆重载聊天时因读盘失败被问候语覆盖导致聊天丢失
   - `globalGuards.js`、`miscPatches.js`、`perfTrace.js`、`gzipHook.js`：页面恢复选区防护、Resize 防护、翻译更新事件无效保存跳过、性能追踪与通用 fetch 工具

---

## 3. 先计划、后执行工作流

1. **先读源码**：接到任何需求或 Bug 修复任务时，必须先只读查看相关的实际源码文件，确认真实调用链与影响范围。
2. **先出中文计划**：在修改、新建或删除仓库中任何文件之前，必须用简体中文列出完整修改计划，明确说明：
   - 拟新建 / 修改 / 删除的具体文件路径；
   - 每个文件的具体改动点与设计原因；
   - 是否涉及版本号递增、是否需要重新运行 `npm run build` 及对应检查/测试命令。
3. **确认后再执行**：**在收到用户明确回复“确认”之前，严禁直接修改、创建或删除仓库中的任何文件**。

---

## 4. 上游原始参考仓库

本仓库基于以下开源 SillyTavern 插件进行本地化改造与针对 **TauriTavern** 的纯前端适配维护。如需对比原版设计思路或排查历史逻辑，可参考上游仓库：

- 上游仓库地址：https://github.com/baibai-git/ST-BaiBai-Tools

---

## 5. 版本号与更新日志规范

### 5.1 版本号递增与同步
- 每次完成经用户确认的功能修改、适配调整或 Bug 修复后，必须按语义化版本（SemVer，通常递增补丁位如 `1.2.0` → `1.2.1`，或按需求递增次版本位）同步更新版本号：
  1. 修改唯一版本源头：`package.json` 中的 `"version"` 字段；
  2. 运行 `npm run build`（自动触发 `scripts/sync-version.mjs` 同步更新 `manifest.json` 的 `"version"` 与 `"js": "bundle/index.js?ver=<新版本号>"`，并将新版本号通过 `vite.config.mjs` 注入到 `bundle/index.js` 中的 `__BBT_VERSION__` 与 `__BBY_VERSION__`）；
  3. 如涉及对外文档版本说明，同步更新 `README.md` 顶部的 `当前版本` 字段。
- 仅修改纯文档/规则文件（如首次创建或修订 `DEV_RULES.md`）且未改动插件代码时，可不递增代码版本号（或按用户指示处理）。

### 5.2 `CHANGELOG.md` 维护规范
- 根目录维护 `CHANGELOG.md`（若尚无此文件，在首次确认时创建）。
- 每次经确认的代码变更完成后，必须在 `CHANGELOG.md` **顶部**追加本次更新记录，格式包含：
  - 版本号与更新日期（如 `## [1.2.1] - YYYY-MM-DD`）
  - 分类清晰的简明改动条目（如新增 / 修复 / 优化 / 适配）。

### 5.3 交付回复格式（便于推 GitHub 与分窗口接力）
- 每次改动并构建验证完成后，回复末尾必须附上简明 **【本次变更清单】**，包含：
  - 当前版本号；
  - 新建 / 修改 / 删除的文件列表；
  - 已执行的构建与检查结果（确认 `bundle/` 产物已更新）；
  - 本次改动要点（可直接作为 Git Commit Message 参考）。
