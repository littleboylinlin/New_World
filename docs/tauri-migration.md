# New World 桌面端 Tauri 2 迁移

> 本文保留迁移阶段的历史记录。表中的版本、产物和测试结论只对应所列提交。后续版本请按[桌面候选版验收](desktop-candidate.md)分别核对打包来源、安装文件和实际升级结果。

`rust-shell` 同时保留 Electron 和 Tauri 2 入口。Electron v0.32.1 是迁移过渡版，Tauri 首版标记为 v0.33.0。浏览器继续使用同一套 Vite 前端。迁移前的对照基线为 `fc5763d449c038869b94c7d9e7ed9a890b8a3e77`（v0.32.0）。

逐项功能等价性、已知缺口和同机 Release 实测见 [v0.32.0 桌面功能对照](desktop-parity.md)。

## desktop/ 文件对照

下表记录 Electron 原实现和对应模块。平台差异、验证结果和发布阻塞项见功能对照与下文。

| 文件 | Tauri 2 方案 |
| --- | --- |
| `ai-bridge.cjs` | `src-tauri/src/local_api/` 保留回环监听、v1 路由、认证、权限、限流、审计和人工确认。主窗口准备就绪后才启动服务。 |
| `ai-provider-store.cjs` | `provider.rs` 和 `vault.rs` 使用原数据结构、原子写入及系统凭据存储，保留 Electron 源文件。 |
| `ai-provider.cjs` | 重用 `shared/ai-provider` 的适配器和校验，Rust 提供本地凭据和可取消的 HTTP 流。主窗口与设定窗口沿用不同权限。 |
| `ai-store.cjs` | Rust 原样读取客户端、令牌哈希和审计数据。与 loopback 服务一并验收。 |
| `backup.cjs` | Rust 保存、读取、列目录、保留计划及确认删除，官方 dialog / opener 选路径及显示文件夹。沿用原 ZIP 和前端加密格式。 |
| `build-macos.mjs` | Tauri CLI 打包 app/DMG，按架构构建。 |
| `build-windows.mjs` | Tauri CLI + NSIS，检查 x64、内置 WebView2 离线安装程序（`offlineInstaller`）、安装位置及覆盖安装。 |
| `capture.cjs` | 官方 global-shortcut、Rust 快捷键校验和速记窗口/最近作品菜单。 |
| `cleanup.cjs` | Rust 按现有语言包命名规则清理过期缓存。WebView 缓存与 Electron profile 分开管理。 |
| `close-behavior.cjs` | Rust 读写原设置，拦截关闭并等待渲染器完成保存，支持后台驻留。 |
| `dictionaries/README.md` | 保留 Chromium 字典来源与说明。 |
| `dictionaries/catalog.json` | `spelling.rs` 复用原文件名目录，提供导入、下载、移除和原 profile 书写。 |
| `dictionaries/en-GB-10-2.bdic` | `spelling/bdict.rs` 将字典表和词条还原给 Hunspell，沿用原离线英式词典。 |
| `dictionaries/en-US-10-2.bdic` | 同上，沿用原离线美式词典。 |
| `dictionaries/licenses/COPYING` | 保留原字典许可并随使用相同字典的 Tauri 安装包分发。 |
| `dictionaries/licenses/COPYING.Apache` | 同上。 |
| `dictionaries/licenses/COPYING.GPL3` | 同上。 |
| `dictionaries/licenses/COPYING.LESSER` | 同上。 |
| `dictionaries/licenses/COPYING.LGPL` | 同上。 |
| `dictionaries/licenses/COPYING.MIT` | 同上。 |
| `dictionaries/licenses/COPYING.MPL` | 同上。 |
| `dictionaries/licenses/LICENSE` | 同上。 |
| `icon.icns` | 复用 macOS 应用图标。 |
| `icon.ico` | 复用 Windows 应用及安装器图标。 |
| `icon.png` | 复用应用图标。 |
| `install-language.ps1` | Rust 校验 SHA-256、语言包元数据及缓存。安装包内置离线语言包。 |
| `installer.nsh` | Tauri NSIS 与文件关联，旧安装位置/快捷方式/任务栏任务的接管需单独验证。 |
| `ipc-guard.cjs` | Tauri 本地 capability、Rust 调用者窗口检查及固定路由校验。外部页面无桌面 IPC 权限。 |
| `language.cjs` | Rust 使用原语言偏好及版本缓存，保留可离线启动能力。 |
| `login-item.cjs` | Windows `login.rs` 继承 `NewWorldBackground` 和系统禁用状态。macOS 使用原 `mainAppService` 类型和启动事件。正式包沿用原 bundle 标识，继承已启用的状态并遵守系统禁用和待授权。本地签名替换后的实际登录待验证。 |
| `macos-install.cjs` | `updates/macos.rs` 校验已签名的 app 归档、版本、架构、bundle 标识和签名要求。 |
| `macos-replace.cjs` | `updates/macos.rs` 等待原进程退出，原位置交换应用，核对新版打开书库的回执。新版启动失败后恢复旧应用。生产包的完整链路未验证。 |
| `macos-swap.js` | Rust 直接调用 macOS 的 `renamex_np` 原子交换。 |
| `macos-update.cjs` | Rust 下载版本绑定的签名归档，支持 R2 优先和 GitHub 回退。 |
| `migration-collect.js` | Electron 的同源页面读取原始数据库，保留记录键、对象存储、索引、原文件和偏好。 |
| `migration-credentials.cjs` | 过渡版使用 Windows DPAPI 或 macOS 钥匙串保护凭据，Tauri 通过 `legacy_credentials/` 交接。 |
| `migration-export.cjs` | Electron 生成带版本和 SHA-256 的 NDJSON，Tauri 验证后通过分块 IPC 还原。 |
| `migration-preload.cjs` | 向专用 Electron WebContents 暴露限域写入接口，主进程核对调用者与来源。 |
| `main.cjs` | Rust 窗口、主题、菜单、托盘、关闭协议、打开文件、PDF 导出和各模块入口。 |
| `mirror-manifest.mjs` | Electron 镜像清单保留，Tauri 签名更新源独立发布。 |
| `playwright-macos.config.mjs` | 继续验证 Electron 安装包。Tauri WKWebView 需独立原生验证。 |
| `playwright-web.config.mjs` | 保留 Electron 专用测试。Tauri 复用可通用的 Playwright 用例及单独原生测试入口。 |
| `playwright.config.mjs` | 保留 Electron Windows 套件。WebView2 可通过 Playwright CDP 复用渲染器用例，原生安装器需改用 Tauri 安装包验证。 |
| `preload.cjs` | TypeScript 适配层沿用 `window.newWorldDesktop`、二进制类型、事件和取消语义。 |
| `prepare-app.mjs` | Tauri CLI 调用原 Vite build，Rust 打包其中的前端和语言资源。 |
| `project-files.cjs` | Rust 限长读写、一次性打开令牌、原子落盘，官方 dialog。 |
| `publish-release.sh` | 保持 Electron 产物和现有升级入口。Tauri 使用独立的签名发布工作流。 |
| `release-plan.mjs` | 现有 Electron 目标计划保留。Tauri 构建目标由平台配置定义。 |
| `release.d.mts` | 继续服务原更新检测；Tauri 安装由独立更新渠道提供。 |
| `release.mjs` | 保留前端版本/发布信息解析。签名校验及安装交给官方 updater 的发布渠道。 |
| `spelling.cjs` | Windows 及 Linux 用 Hunspell、原 `.bdic`、个人词典和原生更正菜单。macOS 沿用系统拼写。 |
| `storage-location.cjs` | `location.rs` 提交原位置和目录切换。macOS 通过 WebKit 独立数据存储将 IndexedDB 和偏好落到原选择目录。Intel 与 Apple Silicon 的实际 WKWebView 搬迁用例通过。 |
| `tray.png` | 复用托盘图标，菜单和唤醒逻辑放入 Rust。 |
| `update-download.cjs` | Electron 过渡版复用原下载器。Tauri 以 Rust 从两个源续传，校验版本和签名。 |
| `update-partial.cjs` | `updates/transfer.rs` 保存 4 MiB 分块进度，重启续传并清理无效分块。 |
| `web-pane.cjs` | `web_pane/` 用 WebView2 及 WKWebView 原生子视图提供单块会话、导航、证书拦截、截图、选区和正文。 |
| `window-theme.cjs` | Rust 读取原主题 JSON，创建窗口时设置底色，并响应主题变更。 |
| `windows-release.d.mts` | 原 Electron 发版检测继续使用；Tauri 签名更新有独立清单。 |
| `windows-release.mjs` | 同上。 |
| `windows-update.cjs` | Tauri updater 验签后运行 NSIS 覆盖安装。Electron 过渡版继续使用自己的升级流程。 |

## 发布风险及验收

- **数据兼容**。Electron 使用 `new-world://app/` 和 Chromium 自有的 IndexedDB / Local Storage 数据文件。WebView2 的 profile/来源与 Electron 有区别，WKWebView 和 WebKitGTK 的磁盘格式也不同。即使设相同的路径也无法原地读取这些数据库。迁移需在原 profile 下保留 Electron 源文件，并用浏览器 API 复制完整记录、Blob、键和索引；保留逻辑数据格式及原选定根目录。未完成的迁移必须显式阻止启动，避免旧用户误在空库写入。系统密文、不同壳并行写入、既有自选路径和中断重试需单独验收。
- **拼写检查**。WebView2 无加载 Chromium 字典的公开 API，Rust 使用原目录和 Hunspell 提供离线检查。需要对照各语言词典、原生建议、更正、输入法和 macOS 系统拼写行为。
- **网页块（web-pane）**。应用子 WebView 需要按页无痕、隔离本地调用权限、拒绝权限/证书例外，并处理弹窗、快照、选区和分隔线。普通 iframe 无法满足这些语义。
- **自动更新**。R2 继续镜像过渡版和 Tauri 的安装包、独立签名更新包及清单。正式签名的版本链、安装器权限、应用和书库恢复以及大陆网络仍需真机验证。
- **安装器**。MSI/NSIS/DMG 的覆盖行为随格式变化。验证安装位置、WebView2 离线可用性、文件关联、登录项目录、系统来源提示、卸载重装以及保留数据。试验构建不得覆盖官方 Electron 安装包。
- **WebView2 与 WKWebView**。CSP/自定义协议、下载、剪贴板、原生打印、字体、输入法、键盘与 child WebView 行为需在两套引擎上实测。WebKitGTK 或 Playwright WebKit 的结果只覆盖各自的运行环境。

## 验证计划

先跑原有构建和 Chromium / WebKit 用例，验证没有破坏浏览器及 Electron 入口。Tauri 在 Windows 上用 WebView2 CDP 复用通用用例，在 Linux 上通过 WebKitWebDriver 驱动实际 Tauri 二进制。Electron 专有 API、原生对话框和签名安装/更新用例需平台 runner 并记录未覆盖的细项。

## 分支运行

```sh
npm ci
npm run desktop
npm run desktop:tauri
npm run build:tauri -- --debug --no-bundle
```

`desktop` 启动 Electron。`desktop:tauri` 针对 Vite 开发服务，设置和书库位于应用数据目录中的 `NewWorld-tauri-dev`，方便并行试用。`build:tauri` 生成使用正式应用来源的二进制，可用于验证真实数据路径。Linux 需要 Rust、WebKitGTK 4.1、GTK 3、AppIndicator、libxdo 和 D-Bus 开发库。Windows 和 Linux 构建离线词典时还需要 C++ 工具链和 libclang。如果机器装了多个 LLVM，可用 `LIBCLANG_PATH` 指向 libclang 的目录。

在目标系统上运行 `npm run build:tauri`。Windows 构建当前用户 NSIS 安装包，内置 WebView2 离线安装器。macOS 构建 app 和 DMG，最低版本为 macOS 13；在匹配的 runner 上可用 `--target aarch64-apple-darwin` 或 `--target x86_64-apple-darwin` 指定架构。测试安装包使用 New World Tauri 和 `com.littleboylinlin.newworld.tauri`，可以与 Electron 并行。正式 Mac 签名配置沿用 `New World.app` 和 `com.littleboylinlin.newworld`，支持覆盖原应用及保留系统授权关系。

## 存储异常与恢复

- 过渡版发现位置配置损坏、登记的外接库离线或待搬迁来源与当前位置不符时会阻止启动。先重新连接原磁盘、恢复原挂载路径和有效配置。不要删除位置文件或用空目录代替原库。
- 过渡版先在目标目录暂存数据库、偏好、词典和模型配置。复用旧位置时，已有同名数据移到目标下的 `.new-world-previous-*`，原位置保留。中断后先核对位置配置及两侧副本，未完成切换时以原库为准。不要混合两个 IndexedDB 目录。副本含私人数据，按原库保护。
- Tauri 首次接管自定义目录必须有已验证的导出。每次 IPC 重新读取记录和二进制块时还会复核行摘要。若过渡版写入中断，残留的 `.library.ndjson.tmp` 会阻止使用上一次的导出。不要手动删除它，请重新打开过渡版并正常退出。Tauri 写入完成标记前会再次打开当前路径核对末行摘要。校验失败先关闭 Tauri，再从过渡版重新导出。已登记的 Tauri 库不再跟随 Electron 的位置变化。活动 WebView 数据目录丢失时先恢复完整目录，勿只恢复完成标记。
- 分块更新包验签失败会清除无效分块，先从另一来源下载整包，再尝试原来源。两个来源均须通过相同签名和版本校验。

## 旧书库导入

1. 从 Electron 的原有更新渠道升级到 v0.32.1。打开应用后会自动导出。若旧版有待处理的自选存储位置切换，先在 Electron 完成。
2. 准备切换时，在 Electron 更新页选择「下载并安装新版」。应用优先从 R2 下载对应平台的安装包，必要时切换至 GitHub。校验安装包后，再保存稿件并导出书库，随后退出过渡版。已安装的 Windows 过渡版会指定原程序目录，新版确认已打开书库后才卸载原程序文件。macOS 在原路径原子交换应用并等待新版书库打开回执，失败时恢复旧应用。原位置不可写时可手动安装。直接从网站下载安装包时，先正常退出过渡版以完成最后一次导出。
3. 首次打开 Tauri 时会校验并导入。若只找到旧版数据目录，会显示「请先打开一次旧版完成导出」和重试按钮。校验失败也可回 Electron 重做导出。全新安装可以直接创建书库。

导出文件为原选定书库根目录下的 `NewWorld-migration/library.ndjson`。头部记录 `schema` 和 Electron 版本，正文保存两个应用数据库的对象存储、索引、原始记录、Blob、File 和 `new-world:` 偏好。末行的 SHA-256 覆盖此前所有行和换行字节。Electron 先写同目录临时文件并同步，再替换上一次导出。Tauri 验证完成才开启导入，中断的部分库可从头重建。导入成功会记录摘要，以后的开机或重新导出不会把记录追加一遍。如果应用在 WebView 将偏好写入磁盘前退出，下次启动会补回尚未保存的偏好。确认另一次启动已读到保存标记后，Tauri 删除这份临时偏好副本。原 Electron 数据、导出文件及备份都保留。

各平台将活跃书库放在所选目录下的 `tauri-webview`。macOS 借助 WebKit 存储配置保留 IndexedDB 和偏好的物理位置，所有本地窗口使用同一数据存储。文件搬迁时先完成副本，再切换位置，原目录继续保留。macOS 15 的 Intel 和 Apple Silicon runner 验证了迁移、再搬迁和目标冲突时回退。已登记的书库目录不可用时，启动显示原生提示并保留位置和待搬迁记录。配置依赖 WebKit SPI，macOS 13、14、外接磁盘和系统升级后的路径仍需实测。

模型密钥和自动备份密码优先通过系统加密存储交接。Windows 通过当前账户 DPAPI 保护过渡文件。macOS 使用钥匙串保护加密导出的密钥，可能需要用户在系统提示中授权。书库可在等待系统授权时打开，模型调用和加密备份会等待凭据交接。旧密文保持原样。系统拒绝访问或凭据无法解封时，应用会列出需要重新录入的项目。已有加密备份仍可用原密码手动恢复。

### 安装包变化

移除内置 Chromium 旧库读取器时，Linux amd64 同版本调试 deb 从 **135.96 MiB** 降为 **17.84 MiB**。Windows x64 Release `7ab9530` 实测为 **293.68 MiB** 的完整离线包和 **10.76 MiB** 的 WebView2 引导包。正式发布流程以离线包为默认。引导包在已安装 WebView2 的 runner 上已验证，缺少运行时的真机及大陆网络待验证。macOS 使用系统 WKWebView。 [Windows 同机数据](desktop-parity.md#windows-x64-release-同机实测)

## 功能状态

| 功能 | Tauri 状态 |
| --- | --- |
| 网页块 | 原分屏接入 WebView2 和 WKWebView。已验证单块会话、隔离书库、正文、截图和证书失败。原版的全部焦点、下载及交互用例仍需逐项对照。 |
| 本地 v1 接口 | Rust 接入原配置、令牌校验、作品权限、人工确认和审计，恢复原有设置入口。Linux 实际 WebView 已测旧令牌、换发、待确认上限、批准和拒绝。与出站模型请求分别验证。 |
| 字典管理 | Windows/Linux 已接回离线检查和原字典管理。编辑器提供标记、右键更正和添加词汇。macOS 使用系统拼写。 |
| PDF 导出 | Windows 使用 WebView2 原生 PDF，macOS 使用 WKWebView 的分页打印操作，Linux 使用 WebKitGTK 的文件打印后端。三个系统使用原稿件打印样式和 A4 版面，直接写入用户通过系统对话框选择的路径。 |
| 签名自动更新 | 官方 updater 校验签名和版本。Windows 使用 NSIS，macOS 原位置交换已验签的 app 并等待启动回执。应用在下载和安装前保存原稿。 |
| 安装与退出 | 两种桌面版可并行安装。Windows 和 macOS 已接回任务栏及 Dock 速记入口。正式 Mac 包沿用原应用身份。旧版直接覆盖、实际登录后的系统授权和 Windows 过渡版安装路径接管仍需验收。 |

## 发布顺序

1. 合并后手动运行 **Checks**，输入 `v0.32.1`。过渡版沿用原来的安装包名称、GitHub Latest 和 R2 的 `latest.json`。请等 Windows x64、macOS Intel 及 Apple Silicon 安装包都上线，并确认旧版更新页能看到过渡版。
2. 在 `main` 运行 **Prepare signed Tauri release**，输入 `v0.33.0`。Windows 默认不使用 Authenticode，macOS 默认使用本地临时签名（`-`），两端沿用 `com.littleboylinlin.newworld`。商业证书和公证可选。macOS 临时签名随构建变化，后续升级用已验签归档内新版的 CDHash 复核待安装应用。
   Tauri 更新签名必需。复用仓库变量 `TAURI_UPDATER_PUBLIC_KEY` 和机密 `TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，在仓库外安全备份。仅在首次确认无密钥时生成，后续版本不得自动换钥。工作流用公钥逐一验签并核对签名版本后创建草稿。
3. 确认过渡版 GitHub 和 R2 安装包、旧更新入口、草稿签名及校验清单有效后发布草稿，保留 Electron v0.32.1 为 GitHub Latest，可以用 `gh release edit v0.33.0 --draft=false --latest=false`。**Mirror release** 校验 GitHub 附件，上传安装器、签名更新包、签名和校验清单至 R2 的版本目录，检查镜像文件大小后发布 `tauri-transition.json`、`tauri-installers.json` 和独立的 `tauri-update.json`。官网沿用按地区选择镜像或 GitHub 的规则，仍可手动选择来源。Tauri 优先请求 R2 清单和安装包，失败时使用 GitHub 的稳定版本元数据或对应签名包，下载后沿用同一版本绑定的签名校验。
4. 后续 Tauri 稳定版继续更新 `tauri-update.json`。保留 Electron v0.32.1 和首个 Tauri 版附件，未迁移用户仍可按上述顺序升级。

CI 测试包用于验证功能。以下真机风险已接受，仍待核实 Windows 和 macOS 上的  v0.32.0 → v0.32.1 → v0.33.0、Tauri → 下一签名版本，以及 WebView2 首装、文件关联、登录项和快捷键、卸载重装、PDF 的文件对话框、中文字体与输入法验证。

## Playwright 验证范围

Windows 的 Playwright 通过 CDP 控制安装后的 WebView2，复用原有书稿对话流程，另测过渡版导出、导入与分页 PDF。macOS 的 Playwright WebKit 项目有独立的浏览器进程，不能附着到应用的 WKWebView。CI 从 DMG 复制实际应用，用仅限调试构建的探针在 WKWebView 内验证同一套库、原稿和偏好；浏览器覆盖仍由原有的 WebKit 套件提供。Linux 通过 WebKitWebDriver 验证实际 Tauri WebView。

```sh
npm run build:tauri -- --debug --no-bundle --features native-smoke
dbus-run-session -- xvfb-run -a npm run test:tauri
```

Windows 与 macOS 的原生测试需用 `--debug --features native-smoke` 构建，可以用 `NEW_WORLD_TAURI_BINARY` 指定已安装的二进制。
macOS 原位置切换用例还需要 `NEW_WORLD_ELECTRON_TRANSITION_DMG` 和 `NEW_WORLD_TAURI_TRANSITION_DMG` 指向两份带签名的安装包。CI 使用临时签名、正式应用标识与专用 runner 账户。

| 原有用例 | 迁移验证 |
| --- | --- |
| `tests/desktop/ai-provider.spec.mjs` | Linux 原生用例复用 `provider-flow.mjs`。 |
| `tests/desktop/web-pane.spec.mjs` | 保留 Electron 套件。在安装后的 WebView2 和 WKWebView 新增同源隔离、截图、正文和证书失败断言。 |
| `tests/desktop/windows.spec.mjs` | 整套依赖 Electron 进程和窗口 API。原有书稿对话由 Windows 原生测试复用。 |
| `tests/desktop/macos.spec.mjs` | Electron 的 DMG 替换及回滚协议由原测试覆盖。Tauri 有独立的 DMG 安装和 WKWebView 用例。 |
| 根目录 Chromium / WebKit 套件 | 验证共用的 Vite 界面，保留原有浏览器及模拟 preload 用例。 |

### 已记录的回归

| 环境和提交 | 结果 |
| --- | --- |
| 实际安装的 WebView2，`6ed968c` | 15 项 WebView2 原生用例（含中文输入组合、批注、伏笔、Markdown 与 DOCX 原生保存、网页块刷新/停止/遮罩快照、暗色主题、离线中/英文切换、`F11` 全屏、`openReadingWindow` 对照窗、留后台及存储冲突回滚）与 16 项 Rust 测试全部通过；另验证拒装到书库、原路径过渡版换壳（`retire_bridge` 清除旧卸载器并保留关联）、就地 `/UPDATE` 与桌面快捷方式向导。 [Windows runner](https://github.com/littleboylinlin/New_World/actions/runs/48975261610/job/150635156510) |
| 实际安装的 WKWebView，`6ed968c` | Apple Silicon 与 Intel 各通过全部 13 项 WKWebView 原生用例（含网页块刷新/停止、v1 完整路由校验、原生备份与批注/伏笔持久化、暗色主题与语言切换）、17 项 Rust 测试及 8 项独立 WebKit 编辑用例。 [Apple Silicon](https://github.com/littleboylinlin/New_World/actions/runs/48975261610/job/150635156850) · [Intel](https://github.com/littleboylinlin/New_World/actions/runs/48975261610/job/150635156743) |
| 实际 WebKitGTK，Linux amd64，`6ed968c` | Linux CI 通过 9 项原生 WebKitGTK 用例及 13 项 Rust 测试。 [Linux runner](https://github.com/littleboylinlin/New_World/actions/runs/48975261610/job/150635156729) |
| GitHub Checks，`6ed968c` | 120 项 Node 单测、460 项 Chromium、64 项浏览器 WebKit、10 项 Electron 网页块、22 项 Windows Electron 与两侧 macOS 各 13 项 Electron 安装回归全部通过。 [完整回归](https://github.com/littleboylinlin/New_World/actions/runs/48975261613) |
| 实际 WebKitGTK，`6ccfaca` | 9 项原生用例、6 项 Rust 测试及 24 项批注、备份和工程 Chromium 用例通过。另从真实迁移书库的「下载原文件」进入 GTK 保存对话框，保存的 300,021 字节与旧原稿逐字节一致。 |
| 实际安装的 WKWebView，Apple Silicon，`0348ba3` | 12 项原生用例、8 项 Rust 测试及 8 项独立的 WebKit 编辑用例通过。使用已授权的钥匙串测试条目恢复旧版模型密钥及备份密码，验证授权等待期间仍能打开书架，移除交接文件后重启仍可用。 [Apple Silicon runner](https://github.com/littleboylinlin/New_World/actions/runs/48462444705/job/148865921789) |
| 实际安装的 WKWebView，Intel，`0348ba3` | 11/12 项原生、8 项 Rust 和 8 项浏览器编辑用例通过。原位置换壳、已授权钥匙串交接、本地 v1 及通知权限通过。系统拼写服务超时，未返回原断言要求的拼写建议。 [Intel runner](https://github.com/littleboylinlin/New_World/actions/runs/48462444705/job/148865921707) |
| 实际安装的 WebView2，`0348ba3` | 6 项 Rust 测试、12/13 项原生 Playwright 通过。网页下载仍未写到所选文件。已安装的 Electron 过渡版生成了可验证的实际导出，Tauri 从中文安装路径启动后登记了相同摘要。旧程序和卸载器仍在原目录。 [Windows runner](https://github.com/littleboylinlin/New_World/actions/runs/48462444705/job/148865921447) |
| 实际安装的 WKWebView，`7ab9530` | Apple Silicon 通过 11/12 项，包含原位置换壳及通知权限。Intel 通过 9/12 项，通知权限通过，原位置换壳及本地 v1 确认用例本轮未完成。两种架构的钥匙串恢复均在打开书架前超时。之后已改为授权等待期间继续打开书库，须复验。 [Apple Silicon](https://github.com/littleboylinlin/New_World/actions/runs/48460183526/job/148858289291) · [Intel](https://github.com/littleboylinlin/New_World/actions/runs/48460183526/job/148858289011) |
| 实际安装的 WebView2，`7ab9530` | 6 项 Rust 测试、12/13 项原生 Playwright 通过。网页下载路径仍无文件，发现 CDP 默认覆盖了浏览器下载路径，已改用原生默认行为待复验。原路径安装通过新旧程序并存时的快捷方式和文件关联断言，随后未观测到新版打开并完成接管。下轮独立读取已安装过渡版的导出和 NSIS 退出状态。 [Windows runner](https://github.com/littleboylinlin/New_World/actions/runs/48460183526/job/148858289271) |
| GitHub Checks，`7ab9530` | Node、Chromium、浏览器 WebKit、Electron 网页块、Windows 和两种 macOS 的 Electron 安装回归全部通过。 [原有套件](https://github.com/littleboylinlin/New_World/actions/runs/48460183430) |
| 实际 WebKitGTK，`b3c85db` | 9 项应用原生用例、5 项 Linux Rust 测试及 119 项 Node 测试通过。 |
| 实际安装的 WebView2，`0c67d99` | 5 项 Rust 测试及 13 项 Playwright 中的 12 项通过，包括旧版启动项、字典选择器和加密备份往返。网页下载通过真实保存对话框选择路径，文件未写出。原目录升级用例在准备旧库时遇到已被升级的数据库版本，已调整为安装前准备。 [Windows runner](https://github.com/littleboylinlin/New_World/actions/runs/48268515192/job/148179994470) |
| 实际安装的 WebView2，`6fe4f3a` | 5 项 Rust 测试及 9 项 Playwright 通过。网页实际下载打开了 Windows「另存为」，用例未识别文件名控件。加密备份用例亦在选文件助手超时，本轮未通过。已调整选文件脚本，并让过渡版原目录接管独立于 Playwright 结果执行。[Windows runner](https://github.com/littleboylinlin/New_World/actions/runs/48263897654/job/148164315663) |
| 实际 WebKitGTK，`6fe4f3a` | 本地重建应用后，9 项原生测试通过。备份、工程、批注、文件夹保存及设定相关的 37 项 Chromium 用例和 119 项 Node 测试通过，包含断网后创建备份。 |
| GitHub Checks，`ba103a6` | Node、Chromium、浏览器 WebKit、Electron 网页块、Windows 和两种 macOS 的 Electron 安装回归均通过。[完整回归](https://github.com/littleboylinlin/New_World/actions/runs/48261515571) |
| 实际安装的 WKWebView，`ba103a6` | Apple Silicon 和 Intel 各通过 10 项原生用例、8 项 Rust 测试及 8 项浏览器编辑用例。新增本地 v1 人工确认正向验证，脚本尝试仍被拦截，AppKit 原生点击经原确认界面执行，审计记录确认成功。[Apple Silicon](https://github.com/littleboylinlin/New_World/actions/runs/48261515416/job/148156295958) · [Intel](https://github.com/littleboylinlin/New_World/actions/runs/48261515416/job/148156295311) |
| 实际安装的 WebView2，`ba103a6` | 11 项原生用例、5 项 Rust 测试及常规安装、原目录更新和卸载通过。Electron 过渡安装器已创建中文目录和桌面快捷方式，独立原目录接管用例在读取旧快捷方式目标时失败，尚未执行到 Tauri 接管。[Windows runner](https://github.com/littleboylinlin/New_World/actions/runs/48261515416/job/148156294761) |
| 实际安装的 WebView2，Windows x64，`111045e` | 11 项原生用例和 5 项 Rust 测试通过。加密备份从 Electron 恢复到 Tauri，再保存新续写并恢复到 Electron，核对原稿、续写和恢复前快照。原路径覆盖的独立用例停在测试脚本创建快捷方式，尚未验证。[Windows runner](https://github.com/littleboylinlin/New_World/actions/runs/48259610319/job/148149855713) |
| 实际安装的 WKWebView，`111045e` | Apple Silicon 与 Intel 各通过 10 项原生用例、Rust 测试和 8 项独立浏览器用例。两种架构均用临时签名包从过渡版的更新界面下载、校验、原位置切换并核对原书库。[Apple Silicon](https://github.com/littleboylinlin/New_World/actions/runs/48259610319/job/148149855656) · [Intel](https://github.com/littleboylinlin/New_World/actions/runs/48259610319/job/148149855284) |
| 实际安装的 WebView2，Windows x64，`43316fb` | 10 项原有原生用例和 5 项 Rust 测试通过。新增加密备份往返用例通过原生对话框及 Electron 到 Tauri 的恢复，反向步骤尚未通过。[Windows runner](https://github.com/littleboylinlin/New_World/actions/runs/48257394129/job/148142397013) |
| 实际安装的 WKWebView，`43316fb` | Intel 通过 9 项原生用例，Apple Silicon 通过 8 项。新加的原目录换壳用例在安装准备阶段失败，Apple Silicon 的系统拼写用例本轮另有一次超时。[Intel](https://github.com/littleboylinlin/New_World/actions/runs/48257394129/job/148142397374) · [Apple Silicon](https://github.com/littleboylinlin/New_World/actions/runs/48257394129/job/148142397547) |
| 实际安装的 WKWebView，`7807276` | 两种架构各通过 9 项原生用例及独立的浏览器编辑回归。新增网页块前进后退、拒绝设备权限和本地 v1 等待原生监听检测。[Intel](https://github.com/littleboylinlin/New_World/actions/runs/48255876141/job/148137328436) · [Apple Silicon](https://github.com/littleboylinlin/New_World/actions/runs/48255876141/job/148137328263) |
| 实际安装的 WebView2，Windows x64，`68a2746` | 10 项原生用例和 5 项 Rust 测试通过。静默安装创建开始菜单入口，未添加桌面快捷方式。另从 R2 下载并安装 v0.32.0，在并存时卸载 Electron 后复验 `.newworld` 系统关联。[Windows runner](https://github.com/littleboylinlin/New_World/actions/runs/48253599981/job/148129755735) |
| 实际安装的 WKWebView，`68a2746` | Intel 通过 9 项原生用例、Rust 测试及独立的浏览器编辑用例。Apple Silicon 通过 8 项原生用例，包括原生网页下载覆盖和 AppKit 拼写建议。本地 v1 用例在探针等待监听前超时，未通过。[Intel](https://github.com/littleboylinlin/New_World/actions/runs/48253599981/job/148129755557) · [Apple Silicon](https://github.com/littleboylinlin/New_World/actions/runs/48253599981/job/148129755340) |
| 实际安装的 WebView2，Windows x64，`d938ae8` | 10 项原生用例和 2 项词典测试通过，覆盖迁移、分页 PDF、本地 v1、DPAPI、启动项、速记、词典右键更正、正文选区存灵感和网页块。新增真实工程冷启动及系统热打开，核对正文和封面 PDF。另验证拒绝安装到书库、自启动保留及卸载保留旧库。[Windows runner](https://github.com/littleboylinlin/New_World/actions/runs/48218294977/job/148011645059) |
| 实际安装的 WKWebView，Apple Silicon 和 Intel，`d938ae8` | 两种架构各通过 8 项原生用例，覆盖旧库、配置信息、分页及封面 PDF、原生 Dock、网页隔离、钥匙串加密导出、自选物理目录与目标冲突时回退、工程冷启动及系统热打开。两种架构均通过更新回滚与登录项规则测试，各自还通过 8 项独立的 WebKit 浏览器编辑用例。[Apple Silicon](https://github.com/littleboylinlin/New_World/actions/runs/48218294977/job/148011645083) · [Intel](https://github.com/littleboylinlin/New_World/actions/runs/48218294977/job/148011644743) |
| 实际 WebKitGTK，Linux amd64 | 通过 9 项原生用例，含新增 GTK 文件输出、两页 A4 和正文抽取。退出导出用例在 Electron 修改旧库，再在 Tauri 核对最终稿和偏好。另验证目录不可用时显示原生提示，退出后未改动旧路径及位置记录。此前 `a9404e7` 记录了 5 项 Rust 单测通过。 |
| GitHub Checks，`68a2746` | Node、Chromium、Electron 网页块，以及 Windows 和两种 macOS 的 Electron 安装回归通过。原有 WebKit 手机卡片连线帧间隔用例失败。[完整回归](https://github.com/littleboylinlin/New_World/actions/runs/48253600017) |
| GitHub Checks，`d938ae8` | Node、Chromium、WebKit、Electron 网页块，以及 Windows 和两种 macOS 的 Electron 安装回归均通过。[完整回归](https://github.com/littleboylinlin/New_World/actions/runs/48218294909) |

既有 WebKit 手机卡片连线测试在 `main` 并发环境也触发过 250 ms 帧间隔阈值。Apple Silicon 在 `d580a37` 有一次正文滚动用例失败，`d938ae8` 已通过。保留原断言和重试配置。若 Mac 浏览器编辑回归再次失败，CI 会使用相同 runner 对照 v0.32.0，并保留本次失败状态。[手机卡片连线基线](https://github.com/littleboylinlin/New_World/actions/runs/47857124595/attempts/1) · [正文滚动失败记录](https://github.com/littleboylinlin/New_World/actions/runs/48217212985/job/148008000495)

`111045e` 的浏览器 WebKit 伏笔用例在添加埋设位置后超时。用同一台 Linux 机器和 Playwright WebKit 各重复三次，本分支与 v0.32.0 各复现一次相同超时。本轮 CI 的章节校对曾出现一处字符移位，重试通过。两版各三次本地校对均通过。[本轮浏览器回归](https://github.com/littleboylinlin/New_World/actions/runs/48259610352/job/148149855368)

`6fe4f3a` 的浏览器 WebKit 手机卡片连线测试两次超过原有 250 ms 帧间隔限制，实测 258 ms 和 289 ms。章节校对一次文字匹配失败，重试通过。断言及重试配置保留。[浏览器 WebKit 回归](https://github.com/littleboylinlin/New_World/actions/runs/48263897707/job/148164315767)

macOS 两种架构的 Release 数据已在同机采集，含安装包、安装占用、首页、书架、原稿和空闲内存。[Release 实测](desktop-parity.md#macos-release-同机实测)

开发密钥已用于验证签名和版本绑定，改动更新包字节后验签被拒绝。生产域名的全链路升级未验证。完整等价性和真机剩余项见功能对照。 [功能对照与剩余问题](desktop-parity.md)
