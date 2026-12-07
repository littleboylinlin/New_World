# New World 桌面端 Tauri 2 迁移

第一阶段在 `rust-shell` 并行提供 Tauri 2（Rust）入口。浏览器继续通过 Vite 工作，Electron 仍使用原入口、预加载脚本及发布流程。对照基线为 `fc5763d449c038869b94c7d9e7ed9a890b8a3e77`（v0.32.0）。

## desktop/ 文件对照

下表记录实现方案及预先识别的限制。实际完成状态见文末。

| 文件 | Tauri 2 方案 |
| --- | --- |
| `ai-bridge.cjs` | Rust loopback HTTP 服务，保留 v1 路由、认证、权限、限流、审计、人工确认和主窗口调度。权限及确认验证完成前不启动该服务。 |
| `ai-provider-store.cjs` | 保留 profile 中的 `NewWorld-ai-providers.json`，Rust 负责原子持久化和系统凭据保护。现有 Electron 密文需按平台验证。 |
| `ai-provider.cjs` | 重用 `shared/ai-provider` 的适配器和校验，Rust 提供本地凭据和可取消的 HTTP 流。主窗口与设定窗口沿用不同权限。 |
| `ai-store.cjs` | Rust 原样读取客户端、令牌哈希和审计数据。与 loopback 服务一并验收。 |
| `backup.cjs` | Rust 保存、读取、列目录、保留计划及确认删除，官方 dialog / opener 选路径及显示文件夹。沿用原 ZIP 和前端加密格式。 |
| `build-macos.mjs` | Tauri CLI 打包 app/DMG，按架构构建。 |
| `build-windows.mjs` | Tauri CLI + NSIS，检查 x64、WebView2 引导程序、安装位置及覆盖安装。 |
| `capture.cjs` | 官方 global-shortcut、Rust 快捷键校验和速记窗口/最近作品菜单。 |
| `cleanup.cjs` | Rust 按现有语言包命名规则清理过期缓存。WebView 缓存与 Electron profile 分开管理。 |
| `close-behavior.cjs` | Rust 读写原设置，拦截关闭并等待渲染器完成保存，支持后台驻留。 |
| `dictionaries/README.md` | 保留 Chromium 字典来源与说明。 |
| `dictionaries/catalog.json` | Chromium 字典目录留给 Electron。Tauri 不提供 Chromium 字典选择。 |
| `dictionaries/en-GB-10-2.bdic` | 暂不支持在 Tauri 加载 Chromium 二进制字典。 |
| `dictionaries/en-US-10-2.bdic` | 暂不支持在 Tauri 加载 Chromium 二进制字典。 |
| `dictionaries/licenses/COPYING` | Electron 字典授权文件，留在原处。 |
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
| `login-item.cjs` | 官方 autostart，沿用 `--background-login` 语义；检查 Windows 原 Run 项及 macOS 登录授权迁移。 |
| `macos-install.cjs` | 正式签名更新由官方 updater 接管。旧 DMG 自动交换流程暂不支持。 |
| `macos-replace.cjs` | 暂不支持 Electron 的 DMG 原路径替换/回滚协议。 |
| `macos-swap.js` | 暂不支持 JXA 交换脚本。 |
| `macos-update.cjs` | 官方 updater 需要独立签名更新包；现有 Electron DMG 更新源不能直接使用。 |
| `main.cjs` | Rust 窗口、主题、菜单、托盘、关闭协议、打开文件、PDF 导出和各模块入口。 |
| `mirror-manifest.mjs` | Electron 镜像清单保留，Tauri 签名更新源独立发布。 |
| `playwright-macos.config.mjs` | 继续验证 Electron 安装包。Tauri WKWebView 需独立原生验证。 |
| `playwright-web.config.mjs` | 保留 Electron 专用测试。Tauri 复用可通用的 Playwright 用例及单独原生测试入口。 |
| `playwright.config.mjs` | 保留 Electron Windows 套件。WebView2 可通过 Playwright CDP 复用渲染器用例，原生安装器需改用 Tauri 安装包验证。 |
| `preload.cjs` | TypeScript 适配层沿用 `window.newWorldDesktop`、二进制类型、事件和取消语义。 |
| `prepare-app.mjs` | Tauri CLI 调用原 Vite build，Rust 打包其中的前端和语言资源。 |
| `project-files.cjs` | Rust 限长读写、一次性打开令牌、原子落盘，官方 dialog。 |
| `publish-release.sh` | 现有 Electron 发布保持原有产物。暂不接入 Tauri 正式发布。 |
| `release-plan.mjs` | 现有 Electron 目标计划保留。Tauri 构建目标由平台配置定义。 |
| `release.d.mts` | 继续服务原更新检测；Tauri 安装由独立更新渠道提供。 |
| `release.mjs` | 保留前端版本/发布信息解析。签名校验及安装交给官方 updater 的发布渠道。 |
| `spelling.cjs` | 保留文本字段的拼写开关。依赖系统 WebView 的拼写功能。Chromium 字典的导入、下载及管理暂不支持。 |
| `storage-location.cjs` | 保留 `NewWorld-location.json`、默认/自选目录、待切换协议。首次读取 Electron IndexedDB 需要跨引擎逻辑迁移。 |
| `tray.png` | 复用托盘图标，菜单和唤醒逻辑放入 Rust。 |
| `update-download.cjs` | 官方 updater 验签、进度与安装；Electron 的未签名安装包缓存不复用。 |
| `update-partial.cjs` | 暂不支持旧安装包断点续传缓存。 |
| `web-pane.cjs` | 评估无痕原生子 WebView、HTTP(S) 导航、禁止权限/IPC、历史/选区/快照、覆盖层和多窗分区。无法保证这些条件的平台暂用原有浏览器链接能力。 |
| `window-theme.cjs` | Rust 读取原主题 JSON，创建窗口时设置底色，并响应主题变更。 |
| `windows-release.d.mts` | 原 Electron 发版检测继续使用；Tauri 签名更新有独立清单。 |
| `windows-release.mjs` | 同上。 |
| `windows-update.cjs` | 官方 updater + Tauri NSIS 的验签更新；暂不安装 Electron EXE。 |

## 发布风险及验收

- **数据兼容**。Electron 使用 `new-world://app/` 和 Chromium 自有的 IndexedDB / Local Storage 数据文件。WebView2 的 profile/来源与 Electron 有区别，WKWebView 和 WebKitGTK 的磁盘格式也不同。即使设相同的路径也无法原地读取这些数据库。迁移需在原 profile 下保留 Electron 源文件，并用浏览器 API 复制完整记录、Blob、键和索引；保留逻辑数据格式及原选定根目录。未完成的迁移必须显式阻止启动，避免旧用户误在空库写入。系统密文、不同壳并行写入、既有自选路径和中断重试需单独验收。
- **拼写检查**。Chromium 的 `.bdic` 和 Electron 菜单与 WebView2/WKWebView 无对应 API。应验证各引擎的系统拼写、输入法和词典语言，标出字典管理缺口。
- **网页块（web-pane）**。应用子 WebView 需要按页无痕、隔离本地调用权限、拒绝权限/证书例外，并处理弹窗、快照、选区和分隔线。普通 iframe 无法满足这些语义。
- **自动更新**。现有镜像指向 Electron 安装包。Tauri 正式更新需要独立产物、受信任的公钥和完整试装。macOS 旧 DMG 回滚与 Windows 恢复下载能力需专项验证。
- **安装器**。MSI/NSIS/DMG 的覆盖行为随格式变化。验证安装位置、WebView2 离线可用性、文件关联、登录项目录、签名/公证、卸载重装以及保留数据。试验构建不得覆盖官方 Electron 安装包。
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

`desktop` 启动 Electron。`desktop:tauri` 针对 Vite 开发服务，设置和书库位于应用数据目录中的 `NewWorld-tauri-dev`，方便并行试用。`build:tauri` 生成使用正式应用来源的二进制，可用于验证真实数据路径。Linux 需要 Rust、WebKitGTK 4.1、GTK 3、AppIndicator、libxdo 和 D-Bus 开发库。

在目标系统上运行 `npm run build:tauri`。Windows 构建当前用户 NSIS 安装包，内置 WebView2 离线安装器。macOS 构建 app 和 DMG，最低版本为 macOS 13；在匹配的 runner 上可用 `--target aarch64-apple-darwin` 或 `--target x86_64-apple-darwin` 指定架构。安装包名称为 New World Tauri，应用标识为 `com.littleboylinlin.newworld.tauri`。这两个值让测试安装可与 Electron 正式版并存。

## 旧书库导入

1. 退出 Electron 后打开 Tauri 安装版。首次启动会在原数据目录发现旧书库并自动导入。若 Electron 仍占用书库，应用会暂停并显示重试入口。若旧版有待处理的存储位置切换，先用 Electron 完成切换再重试。
2. 安装包内置一次性的离线 Chromium 资料读取器。Tauri 在持有 Chromium LevelDB 锁时生成副本，读取器只打开该副本。书库根目录继续沿用旧版的默认位置或 `NewWorld-location.json` 中的自选位置。
3. 导入保留数据库版本、对象存储、键路径、索引、原始记录、Blob、File 和 `new-world:` 本地偏好。完成后前端按原有升级规则打开书库。原始 Chromium 文件留在原目录。导入中断后可以重试。

`npm run build:tauri` 使用当前构建架构的 Electron 运行时打包离线读取器，约增加一个压缩运行时的体积。开发者仍可用 `npm run tauri:prepare-legacy` 单独生成导入资料。Windows 和 macOS 的签名安装包还需验收首次启动路径。

Linux 和 Windows 在所选根目录下使用 Tauri WebView 存储。在 Tauri 设置中切换目录时，应用会在下次启动复制一份 WebView 数据并在成功后更新位置，保留源副本。macOS 由 WKWebView 决定浏览器数据的物理位置，Tauri 可读取 Electron 选定的根目录来导入，但设置中暂不提供搬迁控制。迁移后的编辑写入当前壳的 WebView 存储。

## 已落地与发布缺口

- **窗口和文件**。双壳适配、标题栏、原生菜单、主题、退出保存、后台驻留、速记、快捷键、托盘、独立阅读和设定窗口、项目文件关联及分块读写已接入。任务栏跳转列表和 Dock 快捷菜单尚待迁移。PDF 目前走 WebView 的系统打印面板，Electron 的选定路径直接写出 PDF 仍需逐平台对齐。
- **备份和出站模型请求**。保留原备份 ZIP、保留策略与 AI profile JSON 结构。模型协议和路由复用原服务逻辑，原生 HTTP 请求支持流式读取与取消。新凭据写入系统凭据库，Tauri 在原根目录保存自己的密码和模型配置引用。Electron 的 `safeStorage` 密文保留在原设置中，首次发现需重新录入的旧凭据时，Tauri 会弹窗解释原因并指出对应的设置位置。用户确认后，应用会记录已提示的凭据类别。已有加密备份可继续使用原密码手动恢复。
- **本地入站 v1 接口**。客户端令牌、权限范围、审计及人工确认还未迁入 Rust。Tauri 暂停提供该服务，源配置及审计由 Electron 继续读取。
- **网页块和拼写**。网页块仍由 Electron 提供。Tauri 暂缺私有子 WebView 与其权限、截图和原生视图定位的跨平台验证。Tauri 文本字段使用系统 WebView 的拼写功能，Chromium 字典导入、下载、管理和对应右键菜单未迁移。
- **更新和安装**。试验包使用独立标识。签名更新源、公钥、旧安装目录接管、系统登录项目承接及已签名安装包实测待完成。应用内更新按钮在 Tauri 试验包中隐藏。Tauri 仍需在 Windows 和 macOS 上验证安装、覆盖、系统打开文件、登录项、打印、拼写、输入法及卸载重装。

## Playwright 验证范围

Linux 原生入口使用 Playwright 测试运行器和 WebKitWebDriver 控制实际 Tauri WebView。启动前需有图形会话或 Xvfb、D-Bus 和 WebKitWebDriver。

```sh
npm run build:tauri -- --debug --no-bundle
dbus-run-session -- xvfb-run -a npm run test:tauri
```

Windows 在 WebView2 中通过 CDP 运行原有桌面书稿对话流程。构建同样的 debug 二进制后运行 `npm run test:tauri`。可用 `NEW_WORLD_TAURI_BINARY` 指定二进制。macOS 的 WKWebView 不能通过 Chromium CDP 接入，Playwright 的 WebKit 浏览器项目也无法附着到 Tauri WKWebView，原生 macOS 场景仍需另行验收。

| 原有用例 | Tauri 验证状态 |
| --- | --- |
| `tests/desktop/ai-provider.spec.mjs` | 出站请求与取消复用 `provider-flow.mjs`，Linux 实际 WebView 已运行。独立入站 v1 的关闭状态仍由 Electron 用例验证。 |
| `tests/desktop/web-pane.spec.mjs` | 依赖 Electron 的 `WebContentsView`、session、证书错误及原生截图。Tauri 暂无网页块。 |
| `tests/desktop/windows.spec.mjs` | 依赖 Electron 安装器、`_electron.launch`、对话框替换与主进程操作。Tauri 提供 WebView2 原生入口复用书稿对话流程；安装覆盖、输入法、签名更新、窗口和拼写相关用例尚未在 Windows 实跑。 |
| `tests/desktop/macos.spec.mjs` | 依赖 Electron 进程对象、原 DMG 安装及替换回滚协议。Tauri 的 WKWebView 和 macOS 安装包尚未实跑。 |
| 根目录 Chromium / WebKit 套件 | 验证 Vite 渲染器，包含浏览器专属接口及 mocked preload 测试。原生 Tauri 功能由 `tests/tauri` 套件验证。 |

当前分支仍有上述功能差异，尚未达到第一阶段的完整等价验收。

### 本轮结果

- Linux Tauri debug 构建成功。原生 Playwright 6 项通过，覆盖首次启动自动导入与重启重读、Electron 占用时暂停并重试、旧凭据提示、备份分块写盘及旧密文保留、自选存储目录复制、出站模型请求与流式取消。从 Linux deb 解包后运行应用，自动导入与凭据提示两项复测通过。
- Electron 桌面回归 10 项通过，现有单测 116 项通过，Playwright WebKit 抽测 6 项通过。
- Chromium 全套首跑 452/457。两个写作统计用例单独重跑通过。三个故事设定 AI 用例在本分支和相同环境下的 `main` 基线都出现交互超时。分别是 `tests/story-ai.spec.mjs` 第 72、141、292 行的用例。
