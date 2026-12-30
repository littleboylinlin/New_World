# New World 官网

writenewworld.com 的源码，独立于 App 构建，部署到 Cloudflare Workers（静态资源）。

```bash
cd site
npm ci
npm run build        # 汇集发行元数据，生成 dist/ 与 dist/latest.json
npm test             # 用 tests/fixtures/latest.json 构建并在 wrangler dev 中跑 Playwright
```

- `config.mjs`：站点地址、仓库、许可证与「在线使用」地址（`WEB_APP_URL`）。
- `LATEST_JSON=<文件>`：用本地 JSON 代替 GitHub API；`APP_DIST=<目录>`：把 App 的 Web 构建复制到 `dist/app/`。
- `scripts/images.mjs`：从 `public/app-icon.png` 重新生成 `src/icon-64.png` 和分享预览图 `src/og.png`。
- `notice.html` 内联全部样式和图标，被地区重定向的访客只会请求 `/notice` 这一个地址。

## 发行入口与本地联调

- `scripts/latest.mjs` 先获取 GitHub Latest 上的 Electron 安装包和语言包，再读取 Tauri 安装包清单，必要时从 GitHub 发行列表查找。三种平台都齐全、校验资料有效且版本更新时采用 Tauri 安装包，Electron 语言包保留自己的标签。Tauri 通道不可用时保留过渡版下载。
- `scripts/install-guide.mjs` 从同一份清单生成首页及 `/notice` 的安装、迁移与校验指南。Tauri 安装包匹配 `TAURI-SHA256SUMS.txt`，Electron 匹配 `SHA256SUMS.txt`。回退至 Electron 时提供独立的首次安装链接。若版本、平台、文件名、地址、大小或 SHA-256 无法验证，构建会停止。网页只显示元数据，发行时还需[核验实际文件](../docs/desktop-candidate.md)。
- 手机优先显示「在线使用」。手动选择的中英文通过同源地址 `/app/?lang=zh` 或 `/app/?lang=en` 传给应用。首次打开且应用尚无偏好时生效，网站无法覆盖用户已经保存的应用语言。仅根据浏览器自动显示某种语言时，默认链接仍是 `/app/`。
- 本地联调先在仓库根目录执行 `npm ci` 和 `npm run build`，再在本目录执行 `npm ci` 和 `APP_DIST=../dist npm test`，运行两端连通测试。官网 CI 在测试阶段也会构建应用并传递该路径，覆盖中英文双向跳转和用户已有语言偏好。单独用 `LATEST_JSON=tests/fixtures/latest.json APP_DIST=../dist npm run build` 可在不读取线上发行信息的情况下生成联调站点。测试夹具模拟过渡版回退，不能作为正式安装资料。

## 部署

`.github/workflows/site.yml` 在推送到 main、发布正式版和 Checks 工作流结束时（Checks 用 `GITHUB_TOKEN` 发布的 Release 不会触发 `release` 事件）测试并部署，后者只在线上 `latest.json` 落后时才重新部署。

GitHub 仓库 Settings → Secrets and variables → Actions 中需要：

| Secret | 内容 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 账户 ID |
| `CLOUDFLARE_API_TOKEN` | 账户 API Token，见下 |

API Token（My Profile 或 Manage Account → Account API Tokens → Create Token，可从「Edit Cloudflare Workers」模板改起）：

- Account › Workers Scripts › Edit
- Account › Account Settings › Read
- Zone › Workers Routes › Edit，Zone Resources 只选 `writenewworld.com`

首次部署会把 `writenewworld.com` 和 `www.writenewworld.com` 设为该 Worker 的自定义域名；如果这两个主机名已有 DNS 记录，需要先在 DNS 中删除，否则部署会报记录已存在。`www` 由 `worker.js` 301 跳转到主域名。

## 下载分流

下载按钮指向 `/download/<平台>`（`windows`、`macos-arm64`、`macos-x64`、`lang-zh-CN`、`lang-en`），由 `worker.js` 处理：从 `dist/latest.json` 取当前版本的文件名，Cloudflare 判断的访问地区（`request.cf.country`）为 `CN` 时 302 到 `dl.writenewworld.com/<tag>/<文件名>`（mirror-release 工作流上传的位置），其他地区 302 到 GitHub Release。`?from=mirror` 或 `?from=github` 指定下载源，不再看地区。最新版本没有某个平台时返回 404 页面。不调用第三方 IP 服务，不记录或存储访问者信息。

## 地区重定向规则

中国大陆、朝鲜、伊朗实际网络下的入口与下载**未实测**。本地测试模拟 `request.cf.country`，仅验证 Worker 的跳转选择与页面内容。该测试无法确认线上边缘规则是否启用或实际可达。对外说明前，请用目标地区真实网络记录入口响应、最终地址、平台、文件大小和 SHA-256，无法核验时保留“未实测”标记。

以下为既有规则的配置记录，本地检查无须执行。

把安全规则「连接超时优化」的拦截改为重定向：

1. Cloudflare 控制台 → writenewworld.com → Rules → Overview → Create rule → Redirect Rule。
2. 名称随意，选择 Custom filter expression → Edit expression，填入：
   `(ip.src.country in {"KP" "IR" "CN"} and http.host ne "dl.writenewworld.com" and http.request.uri.path ne "/notice" and not starts_with(http.request.uri.path, "/download/"))`
   （`/download/` 要排除在外：重定向规则先于 worker 执行，不排除的话这些地区的下载请求到不了 worker 的分流。）
3. Then：Type 选 Static，URL 填 `https://writenewworld.com/notice`，Status code 选 302，不勾选 Preserve query string → Deploy。
4. 重定向规则先于 WAF 自定义规则执行，所以原拦截规则此时只会挡住 `/notice` 本身和 `dl.writenewworld.com`。到 Security → Security rules，把「连接超时优化」的表达式临时加上 `and http.request.uri.path ne "/notice"` 再保存。
5. 用中国大陆的检测节点（如 itdog.cn 的 HTTP 测速）访问 `https://writenewworld.com/`，应返回 302 且 Location 为 `/notice`；访问 `/notice` 应返回 200；访问 `/download/windows` 应返回 302 且 Location 在 `dl.writenewworld.com`。也可在 Security → Analytics 里看到这些请求被重定向而非拦截。
6. 确认后删除「连接超时优化」规则。删除后这些地区访问 `dl.writenewworld.com` 将不再被拦截。
