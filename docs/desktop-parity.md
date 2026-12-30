# v0.32.0 桌面功能对照

> 本文保留迁移阶段的历史记录。表中的版本、产物和测试结论只对应所列提交。后续版本请按[桌面候选版验收](desktop-candidate.md)分别核对打包来源、安装文件和实际升级结果。

基准为 Electron v0.32.0（`fc5763d`）。对照原版的主进程、preload、桌面各模块、共用前端和安装发布脚本。平台结果以实际运行的应用为准。浏览器回归覆盖共用前端，桌面专属行为另行验收。

## 书库与界面

| v0.32.0 行为及源码 | Tauri 实现与验证状态 |
| --- | --- |
| `src/library.ts` 和 `src/documents/` 提供写作库、素材库、归档、回收站、作品信息、多版本和章节管理。单作品搜索、分屏、定时历史版本、字体、页面模式与窗口对照沿用同一书库。 | 复用原模块和 IndexedDB 结构。现有浏览器用例保留。Tauri 已覆盖旧库原稿读取和部分编辑器流程。所有独立窗口、键盘输入法及历史版本还须在三种实际安装包中逐项复测。 |
| `src/reader-view.ts` 和 `src/annotations/` 提供原文阅读、批注的选区创建、悬浮、切换显示、跳转和重启后恢复。 | 共用前端保留。Electron 安装版与浏览器 WebKit 用例继续运行。WebView2 已原生验证阅读模式、选区批注、文字标记/行间批注切换与重启持久；Apple Silicon 与 Intel WKWebView 已原生验证选区批注与重启持久。完整重叠批注与定位失效迁移仍在浏览器套件覆盖，三平台全套批注细节仍待补齐。 |
| `src/foreshadowing/` 提供伏笔新增、编辑、自动保存、分作品筛选、关联章节、备份及导入导出。 | 共用实现保留。原 Chromium 和浏览器 WebKit 测试继续运行。WebView2 与 Apple Silicon / Intel WKWebView 已原生验证伏笔新增与重启后持久读回；筛选、关联章节及伏笔导入导出由共用浏览器用例覆盖，Tauri 三平台完整筛选导出回归待补。 |
| `src/ideas/`、`src/tasks/` 和 `desktop/ipc-guard.cjs` 管理灵感、任务、提醒、定期任务、浏览器和系统通知。 | 共用书库和界面保留。macOS 嵌入式 WKWebView 由系统通知中心接管提醒，主窗口读取和请求权限，点通知回到原任务页。Apple Silicon 安装版已验证原任务设置显示系统权限状态。Windows 已验证正文选区存灵感。实际授权提示、投递、唤醒及通知点击仍待系统验收。 |
| `desktop/project-files.cjs`、`desktop/main.cjs` 提供中文路径、读写上限、一次性文件句柄、防覆盖当前脏稿、打开文件时调度已有窗口。前端保存并导入 `.newworld` 和多种原稿、电子书格式。 | `project.rs`、`files.rs` 保留限长、一次性令牌、分块传输及原子写入，共用项目与书库格式。Windows 与两种 macOS 已从中文路径冷启动导入工程，经系统文件关联热打开并验证正文保持原样。Linux 通过实际 GTK 对话框保存了迁移后的 300,021 字节原稿，逐字节一致。各原稿格式完整回归待补。 |
| `src/documents/export.ts` 输出文本、Markdown、HTML、DOCX、EPUB 及 PDF。Electron PDF 走 `printToPDF({printBackground:false, preferCSSPageSize:true})`。 | 非 PDF 导出复用原生成代码，已接入原生保存对话框与分块落盘。实际 WebView2 已通过 Markdown 与 DOCX 原生保存验证，实际 WebView2 和两种 WKWebView 已通过两页 A4 和封面 PDF 导出与正文提取。其余版式、图片、字体及 Mac 实际非 PDF 文件选择器待逐项验收。 |
| `desktop/window-theme.cjs`、`desktop/language.cjs` 和设置页提供系统/手动主题、深色冷启动、英语与中文语言包、离线重启与界面偏好。 | Rust 读取原生偏好，共用主题及语言设置。原外观偏好经过三平台迁移测试。WebView2 已原生验证暗色主题持久化与离线中/英文切换重载；两种 WKWebView 已原生验证暗色主题落盘与切换英文偏好。主题首帧、独立子窗口继承及所有菜单文案回归仍待补齐。 |

## 网页块、词典和协作

| v0.32.0 行为及源码 | Tauri 实现与验证状态 |
| --- | --- |
| `desktop/web-pane.cjs`、`src/documents/web-keep.ts` 的分屏、移动抽屉、单块隔离会话、地址栏、后退/前进/刷新/停止、同块弹窗、证书错误、拒绝设备与位置权限、阻止本地文件和非网页协议。 | `web_pane/` 提供 WebView2 InPrivate 与 WKWebView 非持久化子视图。三种架构验收了隔离 Cookie、Local Storage 和 IndexedDB、阻止本地文件和脚本地址、显示不可信证书错误、历史前进后退、刷新/停止和拒绝设备权限。两种 WKWebView 另验收了网页块之间的会话隔离、拒绝书库 IPC 和下载完成后覆盖原文件。系统保存对话框与弹窗细节待补齐原生回归。 |
| 网页可截屏覆盖原生视图，覆盖层关闭后恢复；分隔线、焦点、上下文菜单与原生视图同步；可复制选区、存灵感/任务、总结选区或全页，并由用户决定是否保存链接。 | 复用原分屏布局、覆盖层、保存和总结流程。原生 WebView 提供选区、标题、正文和截图，三平台验证真实快照与正文读取；WebView2 另验证模态框弹出时转为 `.web-snapshot` 覆盖图并在关闭后恢复。仍须对照原套件验证缩放、拖动分隔线、原生焦点、下载和选区写入全过程。 |
| `desktop/spelling.cjs`、`desktop/main.cjs` 的离线美式/英式字典、已知语言 `.bdic` 文件和链接导入、校验、移除和延迟清理。编辑器右键推荐、更正、加入个人词典。 | Rust 还原原 `.bdic` 词条和词缀，使用 Hunspell，保留个人词典及校验格式。原字典设置和原生更正菜单已接回。macOS 继续使用系统拼写，选区菜单调用 AppKit 获取建议。Windows 已验证旧词典列表、移除、正文标记、原生右键更正和学习词汇重启后仍可用。Linux 已验证词形及个人词典。Apple Silicon 已验证系统建议，Mac 的实际菜单选择与标记待验收。实际导入对话框、链接跳转及所有语言词典待复测。 |
| `desktop/ai-store.cjs` 管理本地 v1 开关、端口、令牌、角色权限、作品范围、审计清理。 | Rust 读写同一 `NewWorld-ai.json` 和 `NewWorld-ai-audit.jsonl`，令牌只保存 SHA-256，设置入口已接回原界面。Linux 原生验证既有令牌、换发立即生效、写入审计和关闭监听。 |
| `desktop/ai-bridge.cjs` 和 `src/ai/executor.ts` 的 v1 路由、回环监听、浏览器来源拒绝、作品授权、串行请求、最多 20 条待确认请求、等待/轮询、变相删除保护、历史和回收站限制。 | Rust 保留原路由协议并调度同一执行器。Linux 和已安装的 WebView2 覆盖完整端点清单、拦截浏览器来源、历史保护、拒绝合成确认、拒绝和批准、重复批准、20 条待确认上限。两种 macOS 的实际 WKWebView 均验证 `/capabilities`、`/history`（含 `skipHistory=true`）、拦截浏览器来源，拒绝脚本合成点击并接受 AppKit 原生点击。超时和撤权竞态细节仍须补齐原生回归。 |
| `desktop/ai-provider.cjs` 提供应用到模型的协议适配、密钥、取消、设定窗口权限和流式读写。 | Tauri 使用共用适配器及原生 HTTP，经不同窗口权限调用。已测试流式取消及安装后书稿对话。系统凭据迁移见下一节。 |

## 数据、窗口与系统集成

| v0.32.0 行为及源码 | Tauri 实现与验证状态 |
| --- | --- |
| `desktop/storage-location.cjs` 的默认和自选目录、待重启切换、更改失败时仍可打开原库。 | Tauri 保留原选择并使用独立的 WebView 书库。macOS 通过 WebKit 存储配置把数据库和偏好写入用户目录。Linux 与两种 macOS 的实际应用已验证保留源数据、搬迁后读取及失败回退；WebView2 已原生验证冲突目标回滚并保留原库与原有文件。已验证找不到登记的书库时保留位置及待搬迁记录，目录恢复后继续处理。Linux 验证了原生错误提示。macOS 13、14、外接磁盘和系统升级后的兼容性未验证。 |
| v0.32.0 的 IndexedDB、应用偏好和原生 JSON 配置保持不变。 | 过渡版自动生成带版本及 SHA-256 的 NDJSON。保留键、索引、原稿、附件和偏好，损坏/缺失可重试，导入中断可恢复，重复启动保留一份书库。Linux 已验证断点边界、自选目录及过渡版正常退出时的新编辑重新导出。正式安装器故障及断电后恢复尚未在真机验证。 |
| `desktop/backup.cjs` 与原生处理器管理日/周备份、立即备份、自选备份路径、手动/自动加密、保护现有 ZIP、恢复前快照和带名单确认的清理。 | 原 ZIP 格式保留，Tauri 接入原计划和分块读写。Windows 验证 Electron 与 WebView2 互相恢复加密备份，核对原稿、新续写和恢复前快照。Linux 原生验证分块落盘；Apple Silicon 与 Intel WKWebView 原生验证 280 KiB ZIP 备份写入、周频与备份密码持久化及保留份数规划。Mac 原生备份恢复与清理交互仍待验收。 |
| Electron 用系统 `safeStorage` 保存模型密钥和自动备份密码。 | Windows 原生用例验证 DPAPI → Credential Manager，密钥实际用于请求，备份密码可读，旧密文和去除过渡文件后的新凭据保留。macOS 过渡版已验证钥匙串加密导出与重复导出。Apple Silicon 的已安装应用用授权的测试条目恢复旧密钥，确认等待钥匙串期间书架可用，备份密码及模型请求在重启后仍可读取。生产版应用的授权提示仍需真机验证。跨账号或系统拒绝解封时应用会显示需重新录入的项目。 |
| `desktop/capture.cjs`、`desktop/main.cjs` 的可改全局快捷键、失效或冲突提示、系统托盘、最近作品、速记小窗、关闭时保存、退出和后台恢复。 | Rust 的 global-shortcut、托盘、窗口事件及原样渲染器已接入。WebView2 已原生验证速记快捷键写入与关闭行为（`background` 隐藏留后台并恢复 `quit`）。真实 Windows/macOS 的托盘交互、快捷键冲突、休眠后恢复和系统菜单测试仍需人工补齐。 |
| Windows 任务栏速记入口，macOS Dock 的速记、新建小说及灵感入口；`desktop/login-item.cjs` 的开机启动及系统登录项识别。 | Windows 原生用例验证启动项继承、系统禁用及速记参数。实际任务栏右键显示待人工验收。macOS 用例验证 AppKit Dock 菜单与速记窗口。macOS 接回 `mainAppService` 及 Apple 登录事件。签名配置沿用原安装身份，代码保持系统待授权及已禁用状态。应用覆盖后实际登录未验证。 |
| `desktop/main.cjs` 的菜单快捷键、窗口最大化/最小化、全屏、Mac 原生标题栏、对照/设定窗口、跨窗口同步、反馈和默认浏览器链接。 | 大部分窗口命令已接入 Rust；前端沿用原布局。WebView2 已原生验证 `F11` 全屏切换与 `openReadingWindow` 独立只读对照窗口。需补齐系统窗口布局、主/副窗口权限、Cmd 保存、编辑快捷键及重新打开焦点的三平台对照。 |

## 安装和发布

| v0.32.0 行为及源码 | Tauri 实现与验证状态 |
| --- | --- |
| `desktop/installer.nsh` 的当前用户安装、目录选择、书库目录拒装、原目录覆盖、桌面/开始菜单快捷方式、卸载清理和原书库保留。 | Windows NSIS 已验证书库目录拒装、Tauri 原路径覆盖、开机启动、静默安装只新增开始菜单快捷方式、卸载保留旧库及卸载 v0.32.0 后仍可正常打开 `.newworld`。原目录换壳已验证过渡版导出、`retire_bridge` 同步调用 `_?=` 移除旧版 `Uninstall New World.exe`、接管桌面/开始菜单快捷方式并保留 `.newworld` 文件关联，新版打开核对导出摘要。已手动选择打开方式后的交接、安装失败后的恢复仍需真机验收。 |
| `desktop/macos-install.cjs`、`desktop/macos-replace.cjs`、`desktop/macos-swap.js` 校验架构和应用标识、原路径替换、重启和坏包启动失败回滚。 | 两个架构均用临时签名安装包通过过渡版更新页、原位置交换和接回书库。后续 Tauri 更新先校验发布签名、应用架构和签名身份，再备份活跃 WebView 书库并交换 app，以打开书库作为回执。两种架构通过原生文件交换与原书库恢复测试。生产版包、实际新版失败后的书库读写及硬中断仍待验证。 |
| `desktop/update-download.cjs` / `desktop/update-partial.cjs` 先选镜像，按 4 MiB 分块、最多六路、断点续传、损坏重试与 GitHub 回退。 | Electron 过渡版复用旧下载器。Rust Tauri 签名更新支持 R2/GitHub 回退、4 MiB 分块、最多六路并发、磁盘续传和版本绑定验签。不支持 Range 时走整包。Rust 单测覆盖恢复已完成块、更换签名时丢弃旧进度以及备用来源仅下载失败块。生产版更新及失败回滚待真机验证。 |
| `site/worker.js` 和 `mirror-release.yml` 让中国大陆默认使用 dl.writenewworld.com，其他地区默认使用 GitHub，并允许用户手动切换来源。 | R2 发布流程已纳入 Tauri 安装器、更新包、签名和清单；官网按原规则生成 Tauri 下载链接，Electron 语言包仍指向自身版本目录。镜像链接、备用地址和签名字段有本地用例。实际生产 Tauri 发布、R2 对象及中国大陆节点下载未验证。 |

## Windows x64 Release 同机实测

在同一 GitHub Actions Windows Server 2025 runner 测量 Electron v0.32.0 的已发布安装包和 Tauri `7807276` 的 Release 安装包。runner 使用 AMD EPYC 9V74、4 个逻辑处理器、约 16 GiB 内存。两版打开同一测试书库及原稿，关闭开场动画，分别预热一次后交错测量五次。启动时间从发起进程到可访问性树出现「最近项目」，打开写作时间从点击写作到「导入」按钮可用。原稿计时从打开书架上的作品详情直到实际预览的可访问性树读到完整正文。内存取首页空闲 3 秒后的进程树，工作集包含可能共享的页面。安装目录大小按文件字节累计，WebView2 的系统共享安装占用未测。

| 指标 | Electron v0.32.0 | Tauri Release |
| --- | ---: | ---: |
| 完整离线安装包 | 100.86 MiB | 293.62 MiB |
| WebView2 引导安装包 | — | 10.70 MiB |
| 应用安装目录 | 318.60 MiB | 25.78 MiB |
| 首页启动中位数 | 700.5 ms | 734.3 ms |
| 打开写作书架中位数 | 84.9 ms | 140.8 ms |
| 从书架打开原稿中位数 | 349.8 ms | 351.4 ms |
| 空闲私有提交内存中位数 | 188.28 MiB | 169.57 MiB |
| 空闲工作集之和中位数 | 382.15 MiB | 467.68 MiB |

两个 Tauri 安装包使用相同 Release 二进制，安装到已有 WebView2 的机器后大小相同。安装包相差 282.92 MiB，差异来自 WebView2 离线安装器和引导程序。引导包在缺少 WebView2 的机器上需要联网下载。大陆初装、无网及网络中断的行为未验证。本轮 Tauri 的首页和书架耗时较长，打开原稿的中位数接近，私有提交内存较低，工作集总量较高。之前同型号 runner 测得 Tauri 首页更快，两次数据均保留。[五轮原始样本](https://github.com/littleboylinlin/New_World/actions/runs/48255876148/job/148137327414) · [上一组 Windows 同机数据](https://github.com/littleboylinlin/New_World/actions/runs/48044254648/job/147401187362)

`fb62b87` 在另一台 Windows Server 2025 runner 上复测。主机为 Intel Xeon Platinum 8370C、4 个逻辑处理器和约 16 GiB 内存。两版各预热一次，使用相同原稿交错测量五次。通过 Windows 原生点击打开作品和原稿，用可访问性树确认完整正文。

| 指标 | Electron v0.32.0 | Tauri Release `fb62b87` |
| --- | ---: | ---: |
| 完整离线安装包 | 100.86 MiB | 293.66 MiB |
| WebView2 引导安装包 | — | 10.73 MiB |
| 应用安装目录 | 318.60 MiB | 25.73 MiB |
| 首页启动中位数 | 903.7 ms | 866.0 ms |
| 打开写作书架中位数 | 108.7 ms | 159.2 ms |
| 从书架打开原稿中位数 | 293.8 ms | 384.9 ms |
| 空闲私有提交内存中位数 | 184.14 MiB | 131.76 MiB |
| 空闲工作集之和中位数 | 378.55 MiB | 373.76 MiB |

本轮 Tauri 的首页启动稍快，书架和原稿打开较慢，空闲私有提交较低。两种 Tauri 安装包的应用目录占用相同。[五轮原始样本](https://github.com/littleboylinlin/New_World/actions/runs/48265527720/job/148169836447)

`7ab9530` 在 Intel Xeon Platinum 8573C、4 个逻辑处理器、约 16 GiB 内存的 Windows Server 2025 runner 上再次完成五轮配对采样。

| 指标 | Electron v0.32.0 | Tauri Release `7ab9530` |
| --- | ---: | ---: |
| 完整离线安装包 | 100.86 MiB | 293.68 MiB |
| WebView2 引导安装包 | — | 10.76 MiB |
| 应用安装目录 | 318.60 MiB | 25.83 MiB |
| 首页启动中位数 | 885.6 ms | 751.8 ms |
| 打开写作书架中位数 | 90.3 ms | 156.4 ms |
| 从书架打开原稿中位数 | 288.5 ms | 357.3 ms |
| 空闲私有提交内存中位数 | 184.89 MiB | 138.20 MiB |
| 空闲工作集之和中位数 | 378.99 MiB | 386.13 MiB |

最近两组配对采样中，Tauri 的空闲私有提交均下降，打开书架与原稿仍需更久。工作集随运行条件浮动，引导包已在自带 WebView2 的 runner 上完成安装。 [`7ab9530` 五轮样本](https://github.com/littleboylinlin/New_World/actions/runs/48460183478/job/148858287648) · [`0c67d99` AMD runner 五轮样本](https://github.com/littleboylinlin/New_World/actions/runs/48268515075/job/148179994327)

## macOS Release 同机实测

分别在 macOS 15 Apple Silicon 和 Intel runner 上安装 Electron v0.32.0 与 Tauri `7807276` 的 Release DMG。两版构建均接入测试观察器。Electron 从 `fc5763d` 构建。每组使用同一台 runner、同一书库和同一份 300 kB UTF-8 原稿，关闭开场动画，预热后交错测量五次。该测试原稿包含一个约 30 万字符的连续长串，用来测量完整读取及换行。观察器在首页、书架和完整原稿正文就绪时记录时间。表中使用中位数。空闲内存取首页空闲三秒后的 RSS 之和，计入 WKWebView 的独立 WebKit 进程，可能包含共享内存。安装占用使用 `du -sk`。

| 指标 | Apple M1 Electron | Apple M1 Tauri | Intel i7-8700B Electron | Intel i7-8700B Tauri |
| --- | ---: | ---: | ---: | ---: |
| DMG | 117.52 MiB | 11.31 MiB | 122.99 MiB | 11.48 MiB |
| 应用安装占用 | 260.18 MiB | 30.73 MiB | 268.30 MiB | 31.27 MiB |
| 首页启动中位数 | 1030.34 ms | 2501.15 ms | 1293.98 ms | 1012.05 ms |
| 打开写作书架中位数 | 36.80 ms | 52.00 ms | 30.70 ms | 60.00 ms |
| 从书架打开原稿中位数 | 66.00 ms | 668.00 ms | 72.20 ms | 830.00 ms |
| 原稿写入页面到下一帧中位数 | 13.10 ms | 557.00 ms | 15.60 ms | 765.00 ms |
| 空闲 RSS 之和中位数 | 438.95 MiB | 240.84 MiB | 324.51 MiB | 174.45 MiB |

Apple M1 runner 为虚拟机，提供 3 个逻辑处理器与 7 GiB 内存。Intel runner 提供 4 个逻辑处理器与 14 GiB 内存。两种 Tauri 构建的 DMG、安装占用与空闲 RSS 均下降。完整正文写入页面后到下一帧仍有较长等待。Apple Silicon 的首页启动仍较慢。[Apple Silicon 原始样本](https://github.com/littleboylinlin/New_World/actions/runs/48255876257/job/148137328489) · [Intel 原始样本](https://github.com/littleboylinlin/New_World/actions/runs/48255876257/job/148137328037) · [前一轮样本](https://github.com/littleboylinlin/New_World/actions/runs/48253599985)

`ba103a6` 复测加入了约 30 万字符的分段中文原稿。每组连续长文和分段原稿各预热一次，各交错测量五次。同一组的两个桌面版读取相同字节。分段原稿结果如下。

| 指标 | Apple M1 Electron | Apple M1 Tauri | Intel i7-8700B Electron | Intel i7-8700B Tauri |
| --- | ---: | ---: | ---: | ---: |
| 首页启动中位数 | 748.50 ms | 2566.15 ms | 998.21 ms | 908.40 ms |
| 打开写作书架中位数 | 31.60 ms | 41.00 ms | 31.00 ms | 57.00 ms |
| 从书架打开原稿中位数 | 50.50 ms | 331.00 ms | 59.80 ms | 395.00 ms |
| 正文写入页面到下一帧中位数 | 8.40 ms | 239.00 ms | 7.10 ms | 328.00 ms |
| 空闲 RSS 之和中位数 | 437.61 MiB | 199.47 MiB | 321.14 MiB | 145.48 MiB |

两种 Mac 的原稿预览仍较慢，大部分等待发生在正文写入页面之后。将归档和富文本批注代码移至使用时加载后，对比 `ba103a6` 与 `6334d85` 的 Vite Release 产物，Tauri 首页静态依赖的未压缩 JavaScript 从 1,294,595 字节减至 528,412 字节，约减少 59%。[Apple Silicon 样本](https://github.com/littleboylinlin/New_World/actions/runs/48261515491/job/148156294874) · [Intel 样本](https://github.com/littleboylinlin/New_World/actions/runs/48261515491/job/148156294211)

`7ab9530` 在相同两种原稿下各完成五轮配对采样。两版对相同的打印内容分别运行原生 PDF 导出。观察器提供临时输出路径，从发起打印计时至文件写完，随后逐份校验页数、页面尺寸和正文。以下分段耗时按每轮的差值计算中位数。

| 场景及指标 | Apple M1 Electron | Apple M1 Tauri | Intel i7-8700B Electron | Intel i7-8700B Tauri |
| --- | ---: | ---: | ---: | ---: |
| DMG | 117.52 MiB | 11.36 MiB | 122.99 MiB | 11.52 MiB |
| 应用安装占用 | 260.18 MiB | 30.85 MiB | 265.46 MiB | 31.32 MiB |
| 连续长文 · 首页 | 1142.12 ms | 2533.32 ms | 1228.06 ms | 852.41 ms |
| 连续长文 · 发起进程到创建窗口 | 867.37 ms | 334.72 ms | 765.47 ms | 294.27 ms |
| 连续长文 · 创建窗口到文档加载 | 103.28 ms | 1338.67 ms | 244.33 ms | 267.51 ms |
| 连续长文 · 文档加载到首页就绪 | 148.59 ms | 955.80 ms | 188.47 ms | 280.13 ms |
| 连续长文 · 打开书架 | 35.90 ms | 57.00 ms | 33.10 ms | 70.00 ms |
| 连续长文 · 打开原稿 | 48.10 ms | 764.00 ms | 61.00 ms | 713.00 ms |
| 连续长文 · 正文写入页面到下一帧 | 7.50 ms | 641.00 ms | 6.80 ms | 637.00 ms |
| 连续长文 · PDF | 288.70 ms | 570.00 ms | 264.60 ms | 711.00 ms |
| 连续长文 · 空闲 RSS | 439.83 MiB | 188.84 MiB | 324.11 MiB | 139.26 MiB |
| 分段原稿 · 首页 | 1014.08 ms | 2793.61 ms | 1002.42 ms | 815.69 ms |
| 分段原稿 · 打开原稿 | 277.60 ms | 343.00 ms | 78.30 ms | 402.00 ms |
| 分段原稿 · PDF | 448.20 ms | 277.00 ms | 528.80 ms | 372.00 ms |

Apple Silicon 的应用窗口创建较早，较长的启动等待集中在 WKWebView 加载文档及渲染首页。两种 Mac 打开连续长文的等待主要出现在正文进入 DOM 后。同一份 PDF 样例的耗时随测试组波动，表中保留两组结果。 [`7ab9530` Apple Silicon 样本](https://github.com/littleboylinlin/New_World/actions/runs/48460183422/job/148858287955) · [`7ab9530` Intel 样本](https://github.com/littleboylinlin/New_World/actions/runs/48460183422/job/148858288273) · [`0c67d99` 对照样本](https://github.com/littleboylinlin/New_World/actions/runs/48268515142) · [`6fe4f3a` PDF 初测](https://github.com/littleboylinlin/New_World/actions/runs/48263897658)

## 接管基线与发布检查

`1038459` 的 [Windows](https://github.com/littleboylinlin/New_World/actions/runs/48804981379) 和 [macOS](https://github.com/littleboylinlin/New_World/actions/runs/48804981359) Release 日志，连续长文各五轮中位数。每格依次为 Electron、Tauri。Windows 为私有提交，Mac 为驻留内存。不同 runner 的绝对时间不可直接比较。

| 平台 | 首页 ms | 书架 ms | 从书架打开原稿 ms | 空闲 MiB |
| --- | --- | --- | --- | --- |
| Windows x64 | 946.6 → 885.7 | 112.5 → 167.7 | 267.2 → 324 | 186.00 → 132.68 |
| Apple Silicon VM | 1682.26 → 2735.20 | 27.5 → 38 | 286 → 649 | 447.42 → 188.17 |
| Intel Mac | 1877.83 → 1385.06 | 32.7 → 69 | 82.4 → 1295 | 319.16 → 138.21 |

两种 Mac 的 Tauri 正文写入到下一帧分别耗时 537 和 1207 ms。Linux 浏览器 WebKit 用相同 30 万连续字符单独测量布局，拆分文本节点改变排版高度且没有稳定收益，保留原文和换行。启动时并行加载语言和输入模块，原稿页省去不展示的续写列表查询。性能结论须使用候选提交的原生样本复核。Windows 保留离线包，已有运行时的机器可另测引导包。

- [ ] 核对候选 SHA 的 Checks、Tauri installers、两个 Release benchmark 和 Website，逐项记录失败与重试。历史 [安装回归](https://github.com/littleboylinlin/New_World/actions/runs/48804981425) 只覆盖基线。
- [ ] 在三平台用独立副本逐级升级，对照原稿及附件散列、批注、元数据、配置、模型调用和加密备份恢复。断电、损坏和拒绝授权后复验原库可读、重试不重复。
- [ ] 验证 Windows 无 WebView2 离线安装、原路径重装、关联、快捷方式、卸载保留；两种 Mac 的本地签名覆盖、钥匙串、登录、外接盘和 macOS 13/14。
- [ ] 验证实际中文输入法、长文编辑与预览、字体打印、网页下载、通知点击、正式服务、签名更新与失败回滚、大陆网络断点和 GitHub 回退。

### 调整启动与原稿读取后的复测

`c096876` 的 [Windows Release](https://github.com/littleboylinlin/New_World/actions/runs/48962521112) 和 [macOS Release](https://github.com/littleboylinlin/New_World/actions/runs/48962521150) 沿用预热后交替五轮的方法。表中为同一作业内 Electron → Tauri 的中位数，不能用不同作业间的差值推断优化收益。

| 平台 | 安装包 MiB | 首页 ms | 连续长文打开 ms | 分段原稿打开 ms | 空闲 MiB |
| --- | --- | --- | --- | --- | --- |
| Windows x64 | 100.86 → 294.37 | 713.7 → 593.0 | 245.1 → 333.8 | 未测 | 185.26 → 139.27 |
| Apple Silicon VM | 117.52 → 11.37 | 1280.35 → 3673.39 | 445.6 → 936 | 378.2 → 518 | 439.56 → 186.42 |
| Intel Mac | 122.99 → 11.54 | 1694.23 → 1569.06 | 81.7 → 1495 | 98.8 → 644 | 324.17 → 137.91 |

Apple Silicon 的 Tauri 创建窗口到文档加载耗时 1916.44 ms，文档加载到首页 1261.41 ms。连续长文写入到下一帧在 Apple Silicon 和 Intel 分别为 765、1314 ms。Windows 引导包 10.75 MiB，两种安装方式在已有 WebView2 的 runner 上均占用 25.75 MiB。现有调整未消除原稿预览退化。该次过渡版测试中两种 Mac 原位置换壳超时，Windows Electron 覆盖更新也曾超时，后续验收需在重载前校验过渡版首次导出，并同时验证退出前的最终导出。

收尾性能与测试收口后的实测（`6ed968c`，[Windows Release](https://github.com/littleboylinlin/New_World/actions/runs/48975261646) 与 [macOS Release](https://github.com/littleboylinlin/New_World/actions/runs/48975261611)）：

| 平台 | 安装包 MiB | 首页 ms | 连续长文打开 ms | 分段原稿打开 ms | 空闲 MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Windows x64 | 100.86 → 294.37（引导包 10.74） | 597.1 → 616.8 | 179.5 → 194.6 | 未测 | 186.78 → 136.89（工作集 383.54 → 384.54） |
| Apple Silicon VM | 117.52 → 11.38 | 944.22 → 2922.38 | 86.7 → 689 | 286.2 → 498 | 442.55 → 185.75 |
| Intel Mac | 122.99 → 11.54 | 1471.20 → 1118.93 | 76.6 → 1155 | 89.9 → 756 | 324.87 → 136.75 |

另见同代码基线 `0c7cf29`（[Windows Benchmark 48973478209](https://github.com/littleboylinlin/New_World/actions/runs/48973478209)）：Windows x64 测得首页 `670.0 → 615.1 ms`、`readManuscriptMs` `226.7 → 218.0 ms`，相较 `c096876` 的 `245.1 → 333.8 ms` 退化已基本消除；Intel Mac 首页持续领先 Electron（`1471.20 → 1118.93 ms`）；Apple Silicon VM 上虚拟化 WKWebView `documentLoaded` 仍需 `1882.31 ms`、连续 30 万字纯正文首帧写入 `536 ms`（Intel `1079 ms`），属于 WebKit 与 Electron/Blink 引擎差异边界，待真实 Apple Silicon / Intel Mac 设备继续抽样对照。

### 收尾进度跟踪（WAL）

| 事项 | 状态 | 目标与涉及文件 | 基线 / 最新提交 | 验证方式与证据 |
| --- | --- | --- | --- | --- |
| 迁移、更新与平台一致性修复 | 已验证 | 已修复 R2 清理保留 Tauri 目录、`tauri-release.yml` 校验 Cargo 版本、`.library.ndjson.tmp` 原位截断守卫、待搬迁重试重检与重启、书库搬迁保留未恢复凭据、过渡更新退出竞态、默认路径规范化、v0.33.0 语言包缓存隔离、分段 Range 失败回退整包、Windows 签名更新重启标记、Windows 正式 `identifier` 与卸载清理、`capture.rs` macOS 托盘 `&` 转义及非 Mac `F11` 全屏 | `f42a6c3` → `6ed968c` | [Checks 48975261613](https://github.com/littleboylinlin/New_World/actions/runs/48975261613) 6/6、[Tauri installers 48975261610](https://github.com/littleboylinlin/New_World/actions/runs/48975261610) 三平台、Node 120/120、`storage-location` 10/10、Rust 单测（Win 16 / Mac 17 / Linux 13）全部通过 |
| macOS/Windows 启动与长文预览性能 | 已验证 | 已实现 `Paths::ready()` 原子缓存、`__NEW_WORLD_TAURI__` 预注 `profileReady` 与语言摘要、WebView 语言包本地校验缓存、去重 `setRecentWorks`、延迟设置面板/任务提醒初始化、零批注预览免重复读库与免 SHA-256 及无观察器、`.reading-text` `break-word` + `contain` 与大文本跳过 `rise` 变换、Windows 基准 `10 ms` 轮询 | `e0ba1c8` → `6ed968c` | [Windows Benchmark 48975261646](https://github.com/littleboylinlin/New_World/actions/runs/48975261646)、[macOS Benchmark 48975261611](https://github.com/littleboylinlin/New_World/actions/runs/48975261611)、Chromium 37/37 与 WebKit 64/64 通过 |
| Tauri 原生功能等价回归补齐 | 已验证 | 已补齐 WebView2 15 项（含批注/伏笔/中文输入组合/Markdown 与 DOCX 导出/网页块刷新停止弹窗覆盖/主题语言快捷键后台关闭/F11/readingWindow/存储回滚）、WKWebView 13 项（含网页刷新停止/v1 完整路由/原生备份与批注伏笔持久化）及 `tauri-checks.yml` Linux WebKitGTK（9 项 Playwright + 13 项 Rust）CI 作业 | `d7fc4d9` → `6ed968c` | [Tauri installers 48975261610](https://github.com/littleboylinlin/New_World/actions/runs/48975261610)：Windows（15 Playwright + 16 Rust）、macOS arm64/x64（各 13 Playwright + 17 Rust + 8 WebKit）、Linux（9 Playwright + 13 Rust）通过 |
| 文档一致性与外部阻塞收口 | 已实现 | 同步 `docs/releases/v0.32.1.md`、`docs/desktop-parity.md`、`docs/tauri-migration.md`、`README.md`、`README.en.md` 并核对全套 CI | `6ed968c` → 本次提交 | 本地 Node 120/120（含 `readme-unit.mjs`）与 `tsc --noEmit` 通过，`6809c40` 的五项工作流均已通过 |
| 实际设备与大陆网络 | 风险已接受，未验证 | macOS 13/14、外接盘、无 WebView2 首装、大陆 R2 断点与生产切换 | `v0.32.0`（生产） / `v0.32.1`（过渡分支） | 当前环境无真机设备、纯净无 WebView2 机器及大陆实网条件，无法本地/CI 验证 |

## 发布后仍需跟踪的风险

- **macOS 系统版本与授权**。自选目录使用 WebKit 存储配置，仍需验证 macOS 13、14、系统升级、外接磁盘和断电恢复。使用生产版安装包核对应用覆盖、钥匙串、开机启动和登录授权。
- **安装和生产渠道**。需要用生产版包运行两跳旧版迁移、Tauri 后续更新、失败回滚、带和不带 WebView2 的 Windows 首装，以及大陆网络下 R2 和备用源下载。该轮对照时的生产 R2 基线为 v0.32.0。后续的 Electron 过渡版与首个 Tauri 版分流见[迁移说明](tauri-migration.md#发布顺序)。
- **回归和性能**。仍需补齐上表未验证的原生用例，测量各平台的编辑、导入和导出，并继续定位 macOS 原稿预览延迟。浏览器 WebKit 的结果只覆盖浏览器。

安装包和浏览器回归的具体记录见迁移文档。 [迁移与验证](tauri-migration.md) · [PR 检查](https://github.com/littleboylinlin/New_World/pull/126/checks)

### 原稿分阶段测量

`tests/tauri/reader-timings.mjs` 共用于 Electron 基线、Tauri 的 macOS 探针和浏览器合成测试。两种原稿均取 30 万个字符并加上头尾标记。仅在测试进程临时安装测量钩子，结束或抛错时还原。网页可在构建后运行 `npx playwright test tests/reader-stages.spec.mjs --project=chromium --project=webkit --workers=1`，WebKit 使用临时持久化空配置。

| 字段 | 毫秒数的含义 |
|---|---|
| `fileRequestMs`、`blobMs`、`decodeMs` | 读取原件记录的请求、读取 Blob、实际调用文本解码器各自耗时。未走对应实现的旧版可缺字段 |
| `decodedMs`、`frameMs` | 保留旧指标。点击原件至正文进入 DOM，以及从 DOM 可见变化至下一帧回调。两者之和为 `readerMs` |
| `layoutMs`、`selectionMs` | 点击至首个可测布局，以及随后分别选中开头与末尾标记并读取选区边界的耗时。首帧回调不保证像素已上屏 |

各阶段存在包含关系，请勿相加。对比时使用同一机器、同一引擎及相同样本，交替运行，确认首尾选区、原文、换行和高度。Linux 浏览器数据不能替代 Windows 和 macOS 安装包基准。
