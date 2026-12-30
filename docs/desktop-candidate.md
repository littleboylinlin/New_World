# New World 桌面候选版验收

这份流程供本地和原生测试环境复用。它不构建签名版本、不上传文件，也不发布 Release。全程使用独立系统账户、临时用户目录和合成书稿。真实作者的书库、密钥、备份和操作系统凭据不参与测试。

## 1. 锁定要验收的对象

用候选构建记录上的完整 40 位 Git 提交号准备独立检出，记录 `git rev-parse HEAD`、`git status --short`、`node --version` 和 `rustc --version`。将目标版本与 `node scripts/tauri-release.mjs version` 对照。Tauri 取 `src-tauri/tauri.conf.json` 的版本，不能把用于 Electron 的 `package.json` 数字当作打包证据。

分别留存下面三组证据。候选提交、产物摘要或系统架构有变化时，在记录中明确标出需要重验的项目。

| 证据 | 可以证明 | 仍要核实 |
| --- | --- | --- |
| [Checks](../.github/workflows/checks.yml) | 指定提交的前端、浏览器和 Electron 检查结果 | Tauri 原生端和最终安装包 |
| [Tauri installers](../.github/workflows/tauri-checks.yml) | 同一提交在各系统上的原生回归、带 `native-smoke` 的调试构建 | 正式身份、签名更新、系统授权、实际安装体验 |
| [Tauri 打包](../.github/workflows/tauri-release.yml)与产物来源记录 | 哪个提交生成哪些文件，签名核对步骤是否成功 | 下列离线文件核对和真实机器安装、迁移与回退 |

## 2. 本地回归

在已配置 Node、浏览器引擎和平台构建依赖的隔离检出中，按需使用以下本地命令。浏览器与站点使用各自的锁文件。生产站点部署和正式发行工作流均不在本流程内。

```sh
npm ci
npm test
npm run test:webkit
npm run test:firefox
cargo test --locked --manifest-path src-tauri/Cargo.toml --features custom-protocol
npm --prefix site ci
APP_DIST=../dist npm --prefix site test
```

上面的命令采用 POSIX Shell。PowerShell 中先运行 `$env:APP_DIST = '../dist'`，再执行 `npm --prefix site test`。未传入应用目录时，官网测试只覆盖站点自身，会跳过应用语言交接。

在 Checks 中看汇总项 `browser-tests` 和 `webkit-tests`。前者要求 Node 单测及全部 Chromium 分片成功，后者要求 WebKit 分片和 Firefox 关键路径都成功。分片失败时打开对应作业查看日志，跳过或取消也不能当作通过。复查波动时在上面的浏览器命令后加 `-- --workers=1 --retries=0`，记录失败时的浏览器、输入法、帧时间和负载。

Linux 原生检查另外需要 WebKitGTK 4.1、WebKitWebDriver、GTK、AppIndicator、D-Bus 和虚拟显示，完整依赖见 [Linux 检查作业](../.github/workflows/tauri-checks.yml)。安装依赖后可以运行以下命令。

```sh
npm run build:tauri -- --debug --no-bundle --features native-smoke
dbus-run-session -- xvfb-run -a npm run test:tauri
```

Windows 按同一工作流的 WebView2 作业安装调试 NSIS 并设置测试路径，再跑 `npm run test:tauri`。Mac 两种架构分别按 WKWebView 作业挂载 DMG 并使用测试专用配置。过渡版固定升级到 v0.33.0，原位置替换用例用首版源码单独构建带探针的 DMG。其余原生用例使用当前版本。Electron 过渡版另走 Windows 的 `npm run build:windows` 和 `npm run test:desktop`，以及 Mac 的 `npm run build:macos` 和 `npm run test:macos`。原生环境缺失时请写「未实测」并列出缺少的系统、安装包或前置版本，保留其他平台结果。

## 3. 核对最终交付文件

取得可信打包记录对应的完整候选目录，在仓库根目录运行下面的只读检查。把两个参数换成实际路径和构建记录中的提交号。结果可以重定向到候选目录以外的 JSON 文件。

```sh
node scripts/check-tauri-candidate.mjs "/path/to/assembled-files" "<40-character-build-commit>"
```

- 命令在检查前后确认当前提交和已跟踪文件的清洁状态。请自行核对未跟踪的源文件和构建依赖，确保没有混入额外内容。
- 目录应包含三种安装包、两个 Mac 更新归档、三个更新签名文件、`tauri-update.json` 和 `TAURI-SHA256SUMS.txt`。核对程序按目标版本生成应有名单，拒绝重复行、漏项、外部路径、非普通文件、摘要差异与版本或平台不符的更新信息。它只读取候选文件，按流计算大文件摘要，输出实际字节数及 SHA-256。
- 校验单只能证明这组文件彼此一致。另把输出与可信打包记录的摘要逐一对照，检查打包任务中的签名验证和产物来源记录。脚本不接触签名密钥，也不验证签名真伪。输出中的 `signatureVerification` 和 `nativeTests` 保持 `not run`。单靠提交号和文件名无法证明二进制来自该提交。
- 通过现有镜像和 GitHub 两条下载路径取得同版产物时，逐一与可信校验单比对。Windows 可用 `Get-FileHash -Algorithm SHA256 -LiteralPath "文件路径"`，Mac 可用 `shasum -a 256 "文件路径"`。来源不明或结果不一致时，停止该平台安装。

## 4. 用实际候选包验收

每个目标至少留一条独立结果。使用 Windows x64、Mac Apple Silicon 和 Mac Intel 原生环境。Linux WebKitGTK 可用于功能回归，不能替代其中任何一项。

| 场景 | 操作与可复查的结果 |
| --- | --- |
| 新装与冷启动 | Windows 分别检查已有与缺少 WebView2 的环境，记录安装器体积和离线行为。Mac 将应用移入可写的应用程序目录，核对芯片和应用身份。记录系统来源提示，不以关闭系统保护作为通过条件。首次离线启动中英界面，输入中英文后退出重开，核对正文与光标位置。 |
| Electron 旧库 | 用前一旧版加入两部作品、原文件、批注、伏笔和任务，记录数量及原文件摘要。转到 Electron v0.32.1，首次导出后再写入唯一段落 `FINAL_EXPORT`。保存，在「设置 → 更新与关于」使用「下载并安装新版」完成最终导出。另测手动安装前完全退出旧版。核对首次 Tauri v0.33.0 导入、重复启动无重复记录、旧库仍保留以及凭据拒绝时的重新录入提示。 |
| 中断和恢复 | 用另一份临时库模拟断开外接盘或中断最终导出。确认没有用空库接管，也没有悄悄回到旧导出。恢复原路径后正常退出过渡版并重试。分别在空环境还原普通及密码备份，核对写入的最后一段和原始附件字节。 |
| Tauri 更新 | 从已发布的前一 Tauri 版升级到这一份候选。使用隔离测试源和与候选相同的交付文件，核对更新清单、平台、签名验证和启动回执。分别验证下载中断、验签拒绝、磁盘空间不足与新版启动失败。新版本无法打开时须保留可用程序及书库。Mac 特别检查原路径整包替换、回退和重新登录后的权限。没有可信候选更新源时写「未实测」。 |
| 日常操作 | 分别测试双击工程冷启动和应用已打开时导入、中文输入法组合输入、托盘或菜单栏速记、PDF 系统保存对话框、取消退出、备份文件夹和卸载重装。记录实际输出文件及错误提示。 |
| 官网与网络 | 记录地区、网络类型、时间、设备与页面实际结果，分别检查首页、网页入口、`/notice`、三条 `/download/` 路由、手选下载源及最终文件摘要。模拟国家字段只能验证路由规则。中国大陆等实际网络若无实机依据，明确写「未实测」。 |

## 5. 结果记录

| 提交号与构建记录 | 系统、架构及 WebView 版本 | 起点 → 终点 | 安装包名称、字节数及 SHA-256 | 场景 / 合成样本 | 结果 | 日志或截图 |
| --- | --- | --- | --- | --- | --- | --- |
| 待填 | 待填 | 待填 | 待填 | 待填 | 未实测 | 待填 |

将失败、首次失败后复测通过、未实测分别记录。错平台、摘要或签名不符、迁移缺数据、无法重开最后一份可用书库、失败更新后原程序不可用，都应阻止该范围的交付。其余平台的结果独立保留。没有完成实际安装与升级验收的平台，不能标记为已通过。
