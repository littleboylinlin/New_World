# v0.32.0 桌面功能对照

基准为 Electron v0.32.0（`fc5763d`）。对照原版的主进程、preload、桌面各模块、共用前端和安装发布脚本。平台结果以实际运行的应用为准。浏览器回归覆盖共用前端，桌面专属行为另行验收。

## 书库与界面

| v0.32.0 行为及源码 | Tauri 实现与验证状态 |
| --- | --- |
| `src/library.ts` 和 `src/documents/` 提供写作库、素材库、归档、回收站、作品信息、多版本和章节管理。单作品搜索、分屏、定时历史版本、字体、页面模式与窗口对照沿用同一书库。 | 复用原模块和 IndexedDB 结构。现有浏览器用例保留。Tauri 已覆盖旧库原稿读取和部分编辑器流程。所有独立窗口、键盘输入法及历史版本还须在三种实际安装包中逐项复测。 |
| `src/reader-view.ts` 和 `src/annotations/` 提供原文阅读、批注的选区创建、悬浮、切换显示、跳转和重启后恢复。 | 共用前端保留。Electron 安装版的原生用例继续运行。Tauri 三平台的完整批注用例未验证。 |
| `src/foreshadowing/` 提供伏笔新增、编辑、自动保存、分作品筛选、关联章节、备份及导入导出。 | 共用实现保留。原 Chromium 和浏览器 WebKit 测试继续运行。Tauri 三平台的完整伏笔用例未验证。 |
| `src/ideas/`、`src/tasks/` 和 `desktop/ipc-guard.cjs` 管理灵感、任务、提醒、定期任务、浏览器和系统通知。 | 共用书库和界面保留，原生通知权限只向主窗口开放。休眠唤醒的提醒、系统通知，以及从通知回到指定任务待平台验收。主窗口选区右键快速保存灵感仍缺菜单接入。 |
| `desktop/project-files.cjs`、`desktop/main.cjs` 提供中文路径、读写上限、一次性文件句柄、防覆盖当前脏稿、打开文件时调度已有窗口。前端保存并导入 `.newworld` 和多种原稿、电子书格式。 | `project.rs`、`files.rs` 保留限长、一次性令牌、分块传输及原子写入，共用项目与书库格式。实际系统文件关联的冷启动、热打开和脏稿保护尚未在三平台用例中覆盖。 |
| `src/documents/export.ts` 的文本、Markdown、HTML、DOCX、EPUB 及 PDF；Electron PDF 走 `printToPDF({printBackground:false, preferCSSPageSize:true})`。 | 非 PDF 导出复用原实现。已安装 WebView2、WKWebView 已通过两页 A4 和正文提取。字体、颜色、所有页边距、图片、模板、文件对话框尚需与原版对照。 |
| `desktop/window-theme.cjs`、`desktop/language.cjs` 和设置页提供系统/手动主题、深色冷启动、英语与中文语言包、离线重启与界面偏好。 | Rust 读取原生偏好，共用主题及语言设置。原外观偏好经过三平台迁移测试。主题首帧、独立子窗口继承、离线语言安装及所有菜单文案的 Tauri 原生回归尚未齐全。 |

## 网页块、词典和协作

| v0.32.0 行为及源码 | Tauri 实现与验证状态 |
| --- | --- |
| `desktop/web-pane.cjs`、`src/documents/web-keep.ts` 的分屏、移动抽屉、单块隔离会话、地址栏、后退/前进/刷新/停止、同块弹窗、证书错误、拒绝设备与位置权限、阻止本地文件和非网页协议。 | **缺口。** Tauri 目前只有在系统浏览器打开普通网页链接，网页块入口仍隐藏。替代方案是 Tauri 原生子 WebView，每块使用独立临时数据存储，并在 WebView2 和 WKWebView 拦截导航、证书、设备权限、下载和弹窗。完成条件包括重启后 Cookie、Local Storage、IndexedDB 均无法恢复。 |
| 网页可截屏覆盖原生视图，覆盖层关闭后恢复；分隔线、焦点、上下文菜单与原生视图同步；可复制选区、存灵感/任务、总结选区或全页，并由用户决定是否保存链接。 | **缺口。** 上述前端行为仍在，Tauri 尚需对应的子视图布局、导航状态、WebView2 / WKWebView 原生快照和只在用户请求时读取的选区、标题及正文。需复刻 `tests/desktop/web-pane.spec.mjs` 的可见性、数据隔离与内容断言。 |
| `desktop/spelling.cjs`、`desktop/main.cjs` 的离线美式/英式字典、已知语言 `.bdic` 文件和链接导入、校验、移除和延迟清理。编辑器右键推荐、更正、加入个人词典。 | **缺口。** Tauri 依赖系统拼写，字典入口仍隐藏。WebView2 与 WKWebView 缺少加载 Chromium `.bdic` 的公开 API。可行方案是用原有许可范围内的 Hunspell 源词典和可验证的 `.bdic` 解析器完成字典管理，再通过编辑器拼写层和原生菜单提供标记、替换及学习。系统 WebView 的默认检查不能作为此项验证。 |
| `desktop/ai-store.cjs` 管理本地 v1 开关、端口、令牌、角色权限、作品范围、审计清理。 | Rust 读写同一 `NewWorld-ai.json` 和 `NewWorld-ai-audit.jsonl`，令牌只保存 SHA-256，设置入口已接回原界面。Linux 原生验证既有令牌、换发立即生效、写入审计和关闭监听。 |
| `desktop/ai-bridge.cjs` 和 `src/ai/executor.ts` 的 v1 路由、回环监听、浏览器来源拒绝、作品授权、串行请求、最多 20 条待确认请求、等待/轮询、变相删除保护、历史和回收站限制。 | Rust 保留原路由协议并调度同一执行器。Linux 和已安装的 WebView2 覆盖完整端点清单、拦截浏览器来源、历史保护、拒绝合成确认、人工拒绝和批准、重复批准、20 条待确认上限。Apple Silicon 的实际 WKWebView 通过合成点击拒绝用例。macOS 本人批准、原版工作内全路由组合、超时和撤权竞态还须补齐原生回归。 |
| `desktop/ai-provider.cjs` 提供应用到模型的协议适配、密钥、取消、设定窗口权限和流式读写。 | Tauri 使用共用适配器及原生 HTTP，经不同窗口权限调用。已测试流式取消及安装后书稿对话。系统凭据迁移见下一节。 |

## 数据、窗口与系统集成

| v0.32.0 行为及源码 | Tauri 实现与验证状态 |
| --- | --- |
| `desktop/storage-location.cjs` 的默认和自选目录、待重启切换、更改失败时仍可打开原库。 | Tauri 读取原位置，验证迁移后固定配置指针。Windows/Linux 使用该目录下的独立 WebView 数据目录。Linux 已验证复制后切换、保存源库及偏好。**macOS 自选目录仍缺等价实现。** WKWebView 的公开 API 支持系统管理的存储和独立标识，无法把 IndexedDB 指定到用户选定文件夹。可行方向是保留同一书库逻辑格式，让原生存储层在选定目录持有书库，并实现迁移日志及原子切换。 |
| v0.32.0 的 IndexedDB、应用偏好和原生 JSON 配置保持不变。 | 过渡版自动生成带版本及 SHA-256 的 NDJSON。保留键、索引、原稿、附件和偏好，损坏/缺失可重试，导入中断可恢复，重复启动保留一份书库。Linux 已验证断点边界和自选目录切换。正式安装器故障及断电后恢复尚未在真机验证。 |
| `desktop/backup.cjs` 与原生处理器管理日/周备份、立即备份、自选备份路径、手动/自动加密、保护现有 ZIP、恢复前快照和带名单确认的清理。 | 原 ZIP 格式保留，Tauri 接入原计划和分块读写。Linux 原生验证分块落盘。与 v0.32.0 互相恢复、全部保留与加密路径在三平台未全面验收。 |
| Electron 用系统 `safeStorage` 保存模型密钥和自动备份密码。 | Windows 过渡版以当前用户 DPAPI 重新保护旧密钥和密码，Tauri 核对原密文后读入 Credential Manager。Windows 原生用例验证密钥实际用于模型请求、备份密码可读、旧密文保留及移除导出文件后仍可使用。跨账户、旧凭据受保护而无法解封、macOS Keychain 的等价迁移尚未验证，应用会提示重新录入。已有加密备份可用原密码恢复。 |
| `desktop/capture.cjs`、`desktop/main.cjs` 的可改全局快捷键、失效或冲突提示、系统托盘、最近作品、速记小窗、关闭时保存、退出和后台恢复。 | Rust 的 global-shortcut、托盘、窗口事件及原样渲染器已接入。真实 Windows/macOS 的托盘、快捷键冲突、休眠后恢复和系统菜单测试仍需补齐。 |
| Windows 任务栏速记入口，macOS Dock 的速记、新建小说及灵感入口；`desktop/login-item.cjs` 的开机启动及系统登录项识别。 | **平台缺口。** Tauri 已处理命令行速记及后台启动，需接回 Windows Jump List 和 macOS Dock 动态菜单，并迁移原注册表启动项及 macOS `mainAppService` 状态。插件运行成功不足以证明原安装的登录设置已继承。 |
| `desktop/main.cjs` 的菜单快捷键、窗口最大化/最小化、全屏、Mac 原生标题栏、对照/设定窗口、跨窗口同步、反馈和默认浏览器链接。 | 大部分窗口命令已接入 Rust；前端沿用原布局。需补齐系统窗口布局、主/副窗口权限、Cmd 保存、编辑快捷键及重新打开焦点的三平台对照。 |

## 安装和发布

| v0.32.0 行为及源码 | Tauri 实现与验证状态 |
| --- | --- |
| `desktop/installer.nsh` 的当前用户安装、目录选择、书库目录拒装、原目录覆盖、桌面/开始菜单快捷方式、卸载清理和原书库保留。 | Tauri 当前能安装独立包，已验证 Windows NSIS 启动。加入书库和非空目录的安装保护，以及拒绝安装、原目录覆盖、卸载后原书库保留的 CI 用例。真实旧版覆盖、特色快捷方式和启动注册项仍需验证。 |
| `desktop/macos-install.cjs`、`desktop/macos-replace.cjs`、`desktop/macos-swap.js` 校验架构和应用标识、原路径替换、重启和坏包启动失败回滚。 | WKWebView 已通过两个架构的安装磁盘映像测试。签名更新使用 Tauri updater。**启动失败回滚缺口**仍需以受签名保护的替换计划、保留的上一版本和启动确认做等价验证。 |
| `desktop/update-download.cjs` / `desktop/update-partial.cjs` 先选镜像，按 4 MiB 分块、最多六路、断点续传、损坏重试与 GitHub 回退。 | Electron 过渡版复用旧下载器。Rust Tauri 签名更新支持 R2/GitHub 回退、4 MiB 分块、最多六路并发、磁盘续传和版本绑定验签。不支持 Range 时走整包。Rust 单测覆盖恢复已完成块、更换签名时丢弃旧进度以及备用来源仅下载失败块。正式签名更新及失败回滚待真机验证。 |
| `site/worker.js` 和 `mirror-release.yml` 让中国大陆默认使用 dl.writenewworld.com，其他地区默认使用 GitHub，并允许用户手动切换来源。 | R2 发布流程已纳入 Tauri 安装器、更新包、签名和清单；官网按原规则生成 Tauri 下载链接，Electron 语言包仍指向自身版本目录。镜像链接、备用地址和签名字段有本地用例。实际生产 Tauri 发布、R2 对象及中国大陆节点下载未验证。 |

## Windows x64 Release 同机实测

在同一 GitHub Actions Windows Server 2025 runner 测量 Electron v0.32.0 的原版安装包和 Tauri `560a50c` 的 Release 安装包。runner 使用 AMD EPYC 9V74、4 个逻辑处理器、约 16 GiB 内存。两版打开同一测试书库及原稿，关闭开场动画，分别预热一次后交错测量五次。启动时间从发起进程到可访问性树出现「最近项目」，打开写作时间从点击写作到「导入」按钮可用。内存取首页空闲 3 秒后的进程树，工作集包含可能共享的页面。安装目录大小按文件字节累计，WebView2 的系统共享安装单列为未测。

| 指标 | Electron v0.32.0 | Tauri Release |
| --- | ---: | ---: |
| 完整离线安装包 | 100.86 MiB | 292.84 MiB |
| WebView2 引导安装包 | 原版无此选项 | 9.79 MiB |
| 应用安装目录 | 318.60 MiB | 22.28 MiB |
| 首页启动中位数 | 703.2 ms | 731.0 ms |
| 打开写作书架中位数 | 84.2 ms | 43.8 ms |
| 空闲私有提交内存中位数 | 186.40 MiB | 150.11 MiB |
| 空闲工作集之和中位数 | 380.03 MiB | 439.71 MiB |

两个 Tauri 安装包使用相同 Release 二进制。在已安装 WebView2 的 runner 上，两种包均装出 22.28 MiB 的应用目录。安装包相差 283.05 MiB，差异来自内嵌的 WebView2 完整离线安装器与引导程序。引导包在未安装 WebView2 的机器上需要下载运行时，中国大陆初装成功率、无网和网络中断时的行为尚未验证。离线包继续承担无需联网的安装路径。编辑输入、导入、导出和 macOS 性能待同机实测。[原始数据与执行日志](https://github.com/littleboylinlin/New_World/actions/runs/47995736072)

三平台的当前安装包结果见 PR。完整等价验收仍有缺口，发布还需完成上述功能、安装更新、真实签名与用户数据验证。[PR 检查](https://github.com/littleboylinlin/New_World/pull/126/checks)
