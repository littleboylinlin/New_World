# v0.32.0 桌面功能对照

基准为 Electron v0.32.0（`fc5763d`）。对照原版的主进程、preload、桌面各模块、共用前端和安装发布脚本。平台结果以实际运行的应用为准。浏览器回归覆盖共用前端，桌面专属行为另行验收。

## 书库与界面

| v0.32.0 行为及源码 | Tauri 实现与验证状态 |
| --- | --- |
| `src/library.ts` 和 `src/documents/` 提供写作库、素材库、归档、回收站、作品信息、多版本和章节管理。单作品搜索、分屏、定时历史版本、字体、页面模式与窗口对照沿用同一书库。 | 复用原模块和 IndexedDB 结构。现有浏览器用例保留。Tauri 已覆盖旧库原稿读取和部分编辑器流程。所有独立窗口、键盘输入法及历史版本还须在三种实际安装包中逐项复测。 |
| `src/reader-view.ts` 和 `src/annotations/` 提供原文阅读、批注的选区创建、悬浮、切换显示、跳转和重启后恢复。 | 共用前端保留。Electron 安装版的原生用例继续运行。Tauri 三平台的完整批注用例未验证。 |
| `src/foreshadowing/` 提供伏笔新增、编辑、自动保存、分作品筛选、关联章节、备份及导入导出。 | 共用实现保留。原 Chromium 和浏览器 WebKit 测试继续运行。Tauri 三平台的完整伏笔用例未验证。 |
| `src/ideas/`、`src/tasks/` 和 `desktop/ipc-guard.cjs` 管理灵感、任务、提醒、定期任务、浏览器和系统通知。 | 共用书库和界面保留，原生通知权限只向主窗口开放。主窗口已接回选区右键保存灵感。已在 Windows 验证正文选区存灵感。休眠唤醒、系统通知及打开指定任务待平台验收。 |
| `desktop/project-files.cjs`、`desktop/main.cjs` 提供中文路径、读写上限、一次性文件句柄、防覆盖当前脏稿、打开文件时调度已有窗口。前端保存并导入 `.newworld` 和多种原稿、电子书格式。 | `project.rs`、`files.rs` 保留限长、一次性令牌、分块传输及原子写入，共用项目与书库格式。Windows 与两种 macOS 已从中文路径冷启动导入工程，经系统文件关联热打开并验证正文保持原样。各原稿格式完整回归待补。 |
| `src/documents/export.ts` 的文本、Markdown、HTML、DOCX、EPUB 及 PDF；Electron PDF 走 `printToPDF({printBackground:false, preferCSSPageSize:true})`。 | 非 PDF 导出复用原实现。实际 WebView2 和两种 WKWebView 已通过两页 A4 和正文提取。三组 runner 都通过原导出界面的封面用例，验证中文标题、作者、副标题、简介与正文分页。其余版式、图片、字体与实际文件选择器待逐项验收。 |
| `desktop/window-theme.cjs`、`desktop/language.cjs` 和设置页提供系统/手动主题、深色冷启动、英语与中文语言包、离线重启与界面偏好。 | Rust 读取原生偏好，共用主题及语言设置。原外观偏好经过三平台迁移测试。主题首帧、独立子窗口继承、离线语言安装及所有菜单文案的 Tauri 原生回归尚未齐全。 |

## 网页块、词典和协作

| v0.32.0 行为及源码 | Tauri 实现与验证状态 |
| --- | --- |
| `desktop/web-pane.cjs`、`src/documents/web-keep.ts` 的分屏、移动抽屉、单块隔离会话、地址栏、后退/前进/刷新/停止、同块弹窗、证书错误、拒绝设备与位置权限、阻止本地文件和非网页协议。 | `web_pane/` 提供 WebView2 InPrivate 与 WKWebView 非持久化子视图。三平台安装包覆盖关闭重开后 Cookie、Local Storage 和 IndexedDB 隔离，阻止本地文件和脚本地址，并显示不可信证书错误。WKWebView 同时验证两个网页块隔离及无书库 IPC。Apple Silicon 验证下载完毕后覆盖原文件。原生保存对话框、设备权限、弹窗和完整历史行为仍需逐项实测。 |
| 网页可截屏覆盖原生视图，覆盖层关闭后恢复；分隔线、焦点、上下文菜单与原生视图同步；可复制选区、存灵感/任务、总结选区或全页，并由用户决定是否保存链接。 | 复用原分屏布局、覆盖层、保存和总结流程。原生 WebView 提供选区、标题、正文和截图，三平台验证真实快照与正文读取。仍须对照原套件验证缩放、覆盖恢复、拖动分隔线、原生焦点、下载和选区写入全过程。 |
| `desktop/spelling.cjs`、`desktop/main.cjs` 的离线美式/英式字典、已知语言 `.bdic` 文件和链接导入、校验、移除和延迟清理。编辑器右键推荐、更正、加入个人词典。 | Rust 还原原 `.bdic` 词条和词缀，使用 Hunspell，保留个人词典及校验格式。原字典设置和原生更正菜单已接回。macOS 继续使用系统拼写，选区菜单调用 AppKit 获取建议。Windows 已验证旧词典列表、移除、正文标记、原生右键更正和学习词汇重启后仍可用。Linux 已验证词形及个人词典。Apple Silicon 已验证系统建议，Mac 的实际菜单选择与标记待验收。实际导入对话框、链接跳转及所有语言词典待复测。 |
| `desktop/ai-store.cjs` 管理本地 v1 开关、端口、令牌、角色权限、作品范围、审计清理。 | Rust 读写同一 `NewWorld-ai.json` 和 `NewWorld-ai-audit.jsonl`，令牌只保存 SHA-256，设置入口已接回原界面。Linux 原生验证既有令牌、换发立即生效、写入审计和关闭监听。 |
| `desktop/ai-bridge.cjs` 和 `src/ai/executor.ts` 的 v1 路由、回环监听、浏览器来源拒绝、作品授权、串行请求、最多 20 条待确认请求、等待/轮询、变相删除保护、历史和回收站限制。 | Rust 保留原路由协议并调度同一执行器。Linux 和已安装的 WebView2 覆盖完整端点清单、拦截浏览器来源、历史保护、拒绝合成确认、人工拒绝和批准、重复批准、20 条待确认上限。两种 macOS 的实际 WKWebView 通过合成点击拒绝用例。macOS 本人批准、原版工作内全路由组合、超时和撤权竞态还须补齐原生回归。 |
| `desktop/ai-provider.cjs` 提供应用到模型的协议适配、密钥、取消、设定窗口权限和流式读写。 | Tauri 使用共用适配器及原生 HTTP，经不同窗口权限调用。已测试流式取消及安装后书稿对话。系统凭据迁移见下一节。 |

## 数据、窗口与系统集成

| v0.32.0 行为及源码 | Tauri 实现与验证状态 |
| --- | --- |
| `desktop/storage-location.cjs` 的默认和自选目录、待重启切换、更改失败时仍可打开原库。 | Tauri 保留原选择并使用独立的 WebView 书库。macOS 通过 WebKit 存储配置把数据库和偏好写入用户目录。Linux 与两种 macOS 的实际应用已验证保留源数据、搬迁后读取及失败回退。已验证找不到登记的书库时保留位置及待搬迁记录，目录恢复后继续处理。Linux 验证了原生错误提示。macOS 13、14、外接磁盘和系统升级后的兼容性未验证。 |
| v0.32.0 的 IndexedDB、应用偏好和原生 JSON 配置保持不变。 | 过渡版自动生成带版本及 SHA-256 的 NDJSON。保留键、索引、原稿、附件和偏好，损坏/缺失可重试，导入中断可恢复，重复启动保留一份书库。Linux 已验证断点边界、自选目录及过渡版正常退出时的新编辑重新导出。正式安装器故障及断电后恢复尚未在真机验证。 |
| `desktop/backup.cjs` 与原生处理器管理日/周备份、立即备份、自选备份路径、手动/自动加密、保护现有 ZIP、恢复前快照和带名单确认的清理。 | 原 ZIP 格式保留，Tauri 接入原计划和分块读写。Linux 原生验证分块落盘。与 v0.32.0 互相恢复、全部保留与加密路径在三平台未全面验收。 |
| Electron 用系统 `safeStorage` 保存模型密钥和自动备份密码。 | Windows 原生用例验证 DPAPI → Credential Manager，密钥实际用于请求，备份密码可读，旧密文和去除过渡文件后的新凭据保留。macOS 实际过渡版已验证钥匙串保护的加密导出与重复导出。钥匙串授权提示及正式签名应用读取仍需本人验证。跨账号或系统拒绝解封时应用会显示需重新录入的项目。 |
| `desktop/capture.cjs`、`desktop/main.cjs` 的可改全局快捷键、失效或冲突提示、系统托盘、最近作品、速记小窗、关闭时保存、退出和后台恢复。 | Rust 的 global-shortcut、托盘、窗口事件及原样渲染器已接入。真实 Windows/macOS 的托盘、快捷键冲突、休眠后恢复和系统菜单测试仍需补齐。 |
| Windows 任务栏速记入口，macOS Dock 的速记、新建小说及灵感入口；`desktop/login-item.cjs` 的开机启动及系统登录项识别。 | Windows 原生用例验证启动项继承、系统禁用及速记参数。实际任务栏右键显示待人工验收。macOS 用例验证 AppKit Dock 菜单与速记窗口。macOS 接回 `mainAppService` 及 Apple 登录事件。签名配置沿用原安装身份，代码保持系统待授权及已禁用状态。应用覆盖后实际登录未验证。 |
| `desktop/main.cjs` 的菜单快捷键、窗口最大化/最小化、全屏、Mac 原生标题栏、对照/设定窗口、跨窗口同步、反馈和默认浏览器链接。 | 大部分窗口命令已接入 Rust；前端沿用原布局。需补齐系统窗口布局、主/副窗口权限、Cmd 保存、编辑快捷键及重新打开焦点的三平台对照。 |

## 安装和发布

| v0.32.0 行为及源码 | Tauri 实现与验证状态 |
| --- | --- |
| `desktop/installer.nsh` 的当前用户安装、目录选择、书库目录拒装、原目录覆盖、桌面/开始菜单快捷方式、卸载清理和原书库保留。 | Windows NSIS 已验证书库目录拒装、Tauri 原路径覆盖、开机启动、静默安装只新增开始菜单快捷方式、卸载保留旧库及卸载 v0.32.0 后仍可正常打开 `.newworld`。过渡版卸载保留 Tauri 开机启动项的用例通过。过渡版到 Tauri 的原目录覆盖、交互安装的可选桌面快捷方式与已手动选择打开方式后的交接仍未验收。 |
| `desktop/macos-install.cjs`、`desktop/macos-replace.cjs`、`desktop/macos-swap.js` 校验架构和应用标识、原路径替换、重启和坏包启动失败回滚。 | 两个架构的 DMG 安装及启动通过。Tauri 先校验发布签名、应用架构和签名身份，再备份活跃 WebView 书库并原子交换 app，以打开书库作为新版启动回执。两种架构已通过原生文件交换与原书库恢复测试。正式签名包端到端验证，以及实际新版失败后的书库读写和硬中断仍未验证。 |
| `desktop/update-download.cjs` / `desktop/update-partial.cjs` 先选镜像，按 4 MiB 分块、最多六路、断点续传、损坏重试与 GitHub 回退。 | Electron 过渡版复用旧下载器。Rust Tauri 签名更新支持 R2/GitHub 回退、4 MiB 分块、最多六路并发、磁盘续传和版本绑定验签。不支持 Range 时走整包。Rust 单测覆盖恢复已完成块、更换签名时丢弃旧进度以及备用来源仅下载失败块。正式签名更新及失败回滚待真机验证。 |
| `site/worker.js` 和 `mirror-release.yml` 让中国大陆默认使用 dl.writenewworld.com，其他地区默认使用 GitHub，并允许用户手动切换来源。 | R2 发布流程已纳入 Tauri 安装器、更新包、签名和清单；官网按原规则生成 Tauri 下载链接，Electron 语言包仍指向自身版本目录。镜像链接、备用地址和签名字段有本地用例。实际生产 Tauri 发布、R2 对象及中国大陆节点下载未验证。 |

## Windows x64 Release 同机实测

在同一 GitHub Actions Windows Server 2025 runner 测量 Electron v0.32.0 的已发布安装包和 Tauri `3b168dc` 的 Release 安装包。runner 使用 AMD EPYC 9V74、4 个逻辑处理器、约 16 GiB 内存。两版打开同一测试书库及原稿，关闭开场动画，分别预热一次后交错测量五次。启动时间从发起进程到可访问性树出现「最近项目」，打开写作时间从点击写作到「导入」按钮可用。内存取首页空闲 3 秒后的进程树，工作集包含可能共享的页面。安装目录大小按文件字节累计，WebView2 的系统共享安装占用未测。

| 指标 | Electron v0.32.0 | Tauri Release |
| --- | ---: | ---: |
| 完整离线安装包 | 100.86 MiB | 293.61 MiB |
| WebView2 引导安装包 | — | 10.55 MiB |
| 应用安装目录 | 318.60 MiB | 25.74 MiB |
| 首页启动中位数 | 780.3 ms | 713.8 ms |
| 打开写作书架中位数 | 96.0 ms | 135.3 ms |
| 空闲私有提交内存中位数 | 185.52 MiB | 172.27 MiB |
| 空闲工作集之和中位数 | 379.47 MiB | 466.17 MiB |

两个 Tauri 安装包使用相同 Release 二进制，安装到已有 WebView2 的机器后大小相同。安装包相差 283.06 MiB，差异来自 WebView2 离线安装器和引导程序。引导包在缺少 WebView2 的机器上需要联网下载。大陆初装、无网及网络中断的行为未验证。这一轮 Tauri 到达首页更快，打开写作书架更慢，进程私有提交内存更低，总工作集更高。另一轮在 AMD EPYC 7763 上观测到两项启动操作均变慢。原稿预览的 Windows 采样尚未完成。[五轮原始样本](https://github.com/littleboylinlin/New_World/actions/runs/48044254648/job/147401187362)

较新的 `68a2746` 在有效的 Windows Release 构建中测得完整离线包 293.61 MiB、引导包 10.70 MiB、安装目录 25.75 MiB。原稿打开的自动测量未完成，保留此前有效的启动和内存样本。[安装包原始记录](https://github.com/littleboylinlin/New_World/actions/runs/48253600045/job/148129754447)

## macOS Release 同机实测

分别在 macOS 15 Apple Silicon 和 Intel runner 上安装 Electron v0.32.0 与 Tauri `68a2746` 的 Release DMG。两版构建均接入测试观察器。Electron 从 `fc5763d` 构建。每组使用同一台 runner、同一书库和同一份 300 kB UTF-8 原稿，关闭开场动画，预热后交错测量五次。观察器在首页、书架和完整原稿正文就绪时记录时间。表中使用中位数。空闲内存取首页空闲三秒后的 RSS 之和，计入 WKWebView 的独立 WebKit 进程，可能包含共享内存。安装占用使用 `du -sk`。

| 指标 | Apple M1 Electron | Apple M1 Tauri | Intel i7-8700B Electron | Intel i7-8700B Tauri |
| --- | ---: | ---: | ---: | ---: |
| DMG | 117.52 MiB | 11.31 MiB | 122.99 MiB | 11.51 MiB |
| 应用安装占用 | 260.18 MiB | 30.73 MiB | 269.30 MiB | 31.27 MiB |
| 首页启动中位数 | 1188.81 ms | 2082.34 ms | 1194.50 ms | 1121.94 ms |
| 打开写作书架中位数 | 40.60 ms | 39.00 ms | 31.70 ms | 68.00 ms |
| 从书架打开原稿中位数 | 306.10 ms | 662.00 ms | 74.30 ms | 857.00 ms |
| 原稿写入页面到下一帧中位数 | 244.80 ms | 547.00 ms | 13.40 ms | 792.00 ms |
| 空闲 RSS 之和中位数 | 439.22 MiB | 241.92 MiB | 318.98 MiB | 174.24 MiB |

Apple M1 runner 为虚拟机，提供 3 个逻辑处理器与 7 GiB 内存。Intel runner 提供 4 个逻辑处理器与 14 GiB 内存。两种 Tauri 构建的 DMG、安装占用与空闲 RSS 均下降。打开原稿的耗时分别增加约 356 ms 和 783 ms，主要等待发生在完整正文进入页面后。Apple Silicon 的首页启动仍较慢。避免无标记时重建全文的修改等待下一轮复测。编辑输入、导入和 PDF 导出尚未完成同机性能采样。[Apple Silicon 原始样本](https://github.com/littleboylinlin/New_World/actions/runs/48253599985/job/148129753943) · [Intel 原始样本](https://github.com/littleboylinlin/New_World/actions/runs/48253599985/job/148129754430) · [前一轮样本](https://github.com/littleboylinlin/New_World/actions/runs/48218294890)

## 发布阻塞项

- **macOS 系统版本与授权**。自选目录使用 WebKit 存储配置，仍需验证 macOS 13、14、系统升级、外接磁盘和断电恢复。使用正式签名安装包核对应用覆盖、钥匙串、开机启动和登录授权。
- **安装和生产渠道**。需要用正式签名包运行两跳旧版迁移、Tauri 后续更新、失败回滚、带和不带 WebView2 的 Windows 首装，以及大陆网络下 R2 和备用源下载。生产 R2 仍以 v0.32.0 为已发布基线。
- **回归和性能**。仍需补齐上表未验证的原生用例，完成 Windows 原稿打开及各平台编辑、导出同机采样，并定位 macOS 原稿预览延迟。浏览器 WebKit 的结果只覆盖浏览器。

安装包和浏览器回归的具体记录见迁移文档。 [迁移与验证](tauri-migration.md) · [PR 检查](https://github.com/littleboylinlin/New_World/pull/126/checks)
