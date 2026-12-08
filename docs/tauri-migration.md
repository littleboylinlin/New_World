# New World 桌面端 Tauri 2 迁移

`rust-shell` 同时保留 Electron 和 Tauri 2 入口。Electron v0.32.1 是迁移过渡版，Tauri 首版标记为 v0.33.0。浏览器继续使用同一套 Vite 前端。迁移前的对照基线为 `fc5763d449c038869b94c7d9e7ed9a890b8a3e77`（v0.32.0）。

逐项功能等价性、已知缺口和同机 Release 实测见 [v0.32.0 桌面功能对照](desktop-parity.md)。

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
| `migration-collect.js` | Electron 的同源页面读取原始数据库，保留记录键、对象存储、索引、原文件和偏好。 |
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

1. 从 Electron 的原有更新渠道升级到 v0.32.1。打开应用后会自动导出。若旧版有待处理的自选存储位置切换，先在 Electron 完成。
2. 准备切换时，在 Electron 更新页选择「下载并安装新版」。应用优先从 R2 下载对应平台的安装包，必要时切换至 GitHub。校验安装包后，再保存稿件并导出书库，最后打开安装器。安装新版前请退出 Electron，避免交替向两套 WebView 书库写入。
3. 首次打开 Tauri 时会校验并导入。若只找到旧版数据目录，会显示「请先打开一次旧版完成导出」和重试按钮。校验失败也可回 Electron 重做导出。全新安装可以直接创建书库。

导出文件为原选定书库根目录下的 `NewWorld-migration/library.ndjson`。头部记录 `schema` 和 Electron 版本，正文保存两个应用数据库的对象存储、索引、原始记录、Blob、File 和 `new-world:` 偏好。末行的 SHA-256 覆盖此前所有行和换行字节。Electron 先写同目录临时文件并同步，再替换上一次导出。Tauri 验证完成才开启导入，中断的部分库可从头重建。导入成功会记录摘要，以后的开机或重新导出不会把记录追加一遍。如果应用在 WebView 将偏好写入磁盘前退出，下次启动会补回尚未保存的偏好。确认另一次启动已读到保存标记后，Tauri 删除这份临时偏好副本。原 Electron 数据、导出文件及备份都保留。

Linux 和 Windows 的新 WebView 数据归档在所选书库根目录下。macOS 的 WKWebView 管理自己的物理目录，仍从旧版选定的书库根目录读取导出文件。迁移完成后 Tauri 会记住自己的书库位置，之后 Electron 单独搬迁时，Tauri 仍会打开已经导入的书库。迁移完成后的编辑属于正在使用的应用。模型密钥和自动备份密码保留在各自的系统凭据存储中，Tauri 若遇到旧凭据引用，会提示重新录入。已有加密备份仍可用原密码手动恢复。

### 安装包变化

Linux amd64 的同版本调试 deb 对照为 **135.96 → 17.84 MiB**，减少约 **118.12 MiB**。包含签名更新和偏好恢复的 v0.33.0 调试 deb 为 **19.12 MiB**。Windows NSIS 继续包含 WebView2 离线安装器。macOS 使用系统提供的 WKWebView。

## 功能状态

| 功能 | Tauri 状态 |
| --- | --- |
| 网页块 | 入口隐藏。WebView2 和 WKWebView 需要分别验证第三方页面的临时会话、定位、截图/选区以及导航、弹窗和权限隔离，普通 iframe 无法提供这些约束。已保存的素材仍随书库迁移，点击其中的普通网页链接会打开默认浏览器。 |
| 本地 v1 接口 | Rust 接入原配置、令牌校验、作品权限、人工确认和审计，恢复原有设置入口。Linux 实际 WebView 已测旧令牌、换发、待确认上限、批准和拒绝。与出站模型请求分别验证。 |
| 字典管理 | 导入、下载和管理入口隐藏。Electron 的 `.bdic` 及其会话字典 API 无法加载到 WebView2 或 WKWebView。编辑器继续使用系统 WebView 提供的拼写检查。 |
| PDF 导出 | Windows 使用 WebView2 原生 PDF，macOS 使用 WKWebView 的分页打印操作。两端使用原稿件打印样式和 A4 版面，直接写入用户通过系统对话框选择的路径。Linux Tauri 隐藏 PDF，保留其他格式。 |
| 签名自动更新 | 官方 updater 校验签名与签名绑定的版本。应用等稿件保存后下载，再次保存后应用更新。仅配置发布公钥和独立渠道的 Windows/macOS 正式构建显示入口。 |
| 安装与退出 | 能并行安装 Electron 和 Tauri。沿用原书库选择，Tauri 使用自己的应用标识和安装路径。任务栏跳转列表、Dock 快捷菜单及旧安装器回滚行为仍由 Electron 提供。 |

## 发布顺序

1. 合并后手动运行 **Checks**，输入 `v0.32.1`。过渡版沿用原来的安装包名称、GitHub Latest 和 R2 的 `latest.json`。请等 Windows x64、macOS Intel 及 Apple Silicon 安装包都上线，并确认旧版更新页能看到过渡版。
2. 在 `main` 运行 **Prepare signed Tauri release**，输入 `v0.33.0`。工作流要求独立的 Tauri 签名密钥和各平台发行证书，创建 GitHub 草稿并验证三份 updater 签名。单独保存密钥和密码，之后沿用同一公钥签名。Windows 需要 `TAURI_WINDOWS_CERTIFICATE`、`TAURI_WINDOWS_CERTIFICATE_PASSWORD`；macOS 需要 `APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_ID`、`APPLE_PASSWORD` 及 `APPLE_SIGNING_IDENTITY`、`APPLE_TEAM_ID`。Updater 使用仓库变量 `TAURI_UPDATER_PUBLIC_KEY` 和机密 `TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。
3. 完成真机验证后发布草稿，保留 Electron v0.32.1 为 GitHub Latest，可以用 `gh release edit v0.33.0 --draft=false --latest=false`。**Mirror release** 校验 GitHub 附件，上传安装器、签名更新包、签名和校验清单至 R2 的版本目录，检查镜像文件大小后发布 `tauri-transition.json`、`tauri-installers.json` 和独立的 `tauri-update.json`。官网沿用按地区选择镜像或 GitHub 的规则，仍可手动选择来源。Tauri 优先请求 R2 清单和安装包，失败时使用 GitHub 的稳定版本元数据或对应签名包，下载后沿用同一版本绑定的签名校验。
4. 后续 Tauri 稳定版继续更新 `tauri-update.json`。保留 Electron v0.32.1 和首个 Tauri 版附件，未迁移用户仍可按上述顺序升级。

签名和公证需要正式证书。本分支的 CI 测试包用于验证功能。发布前仍需用正式包在 Windows 和 macOS 真机完成 v0.32.0 → v0.32.1 → v0.33.0、Tauri → 下一签名版本，以及 WebView2 首装、文件关联、登录项和快捷键、卸载重装、PDF 的文件对话框、中文字体与输入法验证。

## Playwright 验证范围

Windows 的 Playwright 通过 CDP 控制安装后的 WebView2，复用原有书稿对话流程，另测过渡版导出、导入与分页 PDF。macOS 的 Playwright WebKit 项目有独立的浏览器进程，不能附着到应用的 WKWebView。CI 从 DMG 复制实际应用，用仅限调试构建的探针在 WKWebView 内验证同一套库、原稿和偏好；浏览器覆盖仍由原有的 WebKit 套件提供。Linux 通过 WebKitWebDriver 验证实际 Tauri WebView。

```sh
npm run build:tauri -- --debug --no-bundle
dbus-run-session -- xvfb-run -a npm run test:tauri
```

Windows 与 macOS 的原生测试需用 `--debug --features native-smoke` 构建，可以用 `NEW_WORLD_TAURI_BINARY` 指定已安装的二进制。

| 原有用例 | 迁移验证 |
| --- | --- |
| `tests/desktop/ai-provider.spec.mjs` | Linux 原生用例复用 `provider-flow.mjs`。 |
| `tests/desktop/web-pane.spec.mjs` | 依赖 Electron 的 `WebContentsView`、私有 session、证书错误和截图，网页块关闭时由 Electron 套件覆盖。 |
| `tests/desktop/windows.spec.mjs` | 整套依赖 Electron 进程和窗口 API。原有书稿对话由 Windows 原生测试复用。 |
| `tests/desktop/macos.spec.mjs` | Electron 的 DMG 替换及回滚协议由原测试覆盖。Tauri 有独立的 DMG 安装和 WKWebView 用例。 |
| 根目录 Chromium / WebKit 套件 | 验证共用的 Vite 界面，保留原有浏览器及模拟 preload 用例。 |

### 第二阶段结果

- 本地 TypeScript/Vite 前端构建和 119 项 Node 单测通过。
- Linux 原生 Playwright 5 项通过，含缺失导出、校验失败、中断恢复、原稿分块、重启幂等、备份、路径切换及旧凭据提示。
- 现有 Chromium 抽测 59 项通过，覆盖书稿对话、编辑器、外观、分屏和写作历史。
- 使用临时签名密钥验证了 Tauri 签名格式，签名携带发布版本，改动文件字节后验签被拒绝。正式 Authenticode、Apple 公证和线上升级仍待验证。
- macOS 额外尝试运行完整的浏览器 WebKit 套件时，Apple Silicon runner 通过 59 项，外观、输入和触控相关的 6 项失败。macOS 安装包工作流现运行原生 WKWebView 用例和已有的编辑场景；完整浏览器套件由原有 Checks 继续运行。
- 本地 Playwright WebKit 编辑场景 8 项通过。Electron 的深色主题重启用例在改用独立导出视图后复测通过。
- CI 已构建 Windows x64 NSIS 和两个 macOS DMG。调试包分别为 **294.17 MiB**、**17.44 MiB**（Apple Silicon）和 **16.76 MiB**（Intel）。两个 macOS runner 的原生 WKWebView 迁移用例通过。该轮的独立 PDF 用例因共享 WKWebView 测试库未能到达打印，Windows 原生用例因 CDP 未监听未运行。已隔离两份 WKWebView 测试库，并改为调试包显式传入 WebView2 连接端口。[初次平台测试](https://github.com/littleboylinlin/New_World/actions/runs/47850687033)
- 启动导出延后到 Electron 主窗口就绪后，保留原有窗口的启动顺序。Electron 网页块和出站模型请求回归 10 项通过。
- 从 Linux deb 解包后，旧库导入和旧凭据提示两项通过。
- 原有 GitHub Checks 全部通过，覆盖 Chromium 457 项、浏览器 WebKit 65 项、Electron Windows 22 项、两种 macOS Electron 各 13 项，以及网页块和出站请求 10 项。[原有回归](https://github.com/littleboylinlin/New_World/actions/runs/47853096642)
- WebView2 CDP 接通后，原有书稿对话通过，已安装的 WebView2 也通过独立迁移探针。另有两个 WKWebView runner 通过迁移探针。Mac 在同步打印时超时，已切换到 AppKit 异步打印；Windows 的 PDF 测试也修正了 PDF.js 清理调用。[原生复测](https://github.com/littleboylinlin/New_World/actions/runs/47855055791)
- PR 的 **Tauri installers** 在 Windows x64、Apple Silicon 和 Intel Mac 上构建并安装了调试包。Windows 在 WebView2 中通过 2 项原生用例，覆盖书稿对话、旧库迁移和分页 PDF；两种 macOS 各在 WKWebView 中通过 2 项原生用例，覆盖旧库迁移和两页 A4 PDF。两种 macOS 还各通过 8 项已有编辑场景。最终调试包为 Windows x64 **294.16 MiB**、Apple Silicon **17.46 MiB**、Intel **16.77 MiB**。[安装包与原生 Playwright](https://github.com/littleboylinlin/New_World/actions/runs/47857124488)
- 同一提交的 Chromium 和 Electron 回归通过。浏览器 WebKit 两次全套各通过 64/65。`story-settings-touch.spec.mjs` 的手机连线功能断言通过，首次和重跑的最大帧间隔分别为 273 / 252 ms 和 277 / 261 ms，均超过 250 ms 阈值。在本分支和 `main` 基线单独运行该用例均通过。在 `main` 并发运行触控套件也复现同一断言，采样为 337 / 381 ms。[浏览器回归首轮](https://github.com/littleboylinlin/New_World/actions/runs/47857124595/attempts/1) · [单独重跑](https://github.com/littleboylinlin/New_World/actions/runs/47857124595/attempts/2)
- 本地全套浏览器 WebKit 为 63/65，未通过的是手机连线帧间隔和触屏光标动画采样。两项针对性复测通过。
- Apple Silicon 的安装包用例发现，导入后立即退出会在下一次启动时丢失外观偏好。`ae89044` 将临时偏好副本保留到另一次进程启动确认写入。修复后三个平台各通过 2 项原生用例，覆盖旧库、原稿、偏好和两页 A4 PDF。两种 macOS 还各通过 8 项现有浏览器编辑用例。[问题复现](https://github.com/littleboylinlin/New_World/actions/runs/47861061119/job/146774968854) · [修复后安装包](https://github.com/littleboylinlin/New_World/actions/runs/47982837080)
- 修复后的 Linux amd64 调试 deb 通过 5 项原生用例。偏好用例模拟 WebView 写盘前退出，确认重启补回丢失的偏好、保留仍在的用户修改，并在后续启动确认保存后清理副本。
- 浏览器 WebKit 的伏笔用例曾在等待「关联章节」时超时，整套为 64/65。本地针对该用例重复执行时，分支通过 2/3，`main` 基线通过 14/14。`ae89044` 的同一浏览器整套 65 项通过。[超时记录](https://github.com/littleboylinlin/New_World/actions/runs/47861061116/job/146774966240) · [修复后浏览器 WebKit](https://github.com/littleboylinlin/New_World/actions/runs/47982837097/job/147196027742)
