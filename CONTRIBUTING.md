# 给 New World 反馈问题或提交改动

[English](#english) · [快速开始](README.md) · [旧包与恢复](docs/backup-recovery.md)

## 保护书稿

GitHub Issue、评论、附件和测试日志可能公开。请使用虚构的书名、段落和一份全新的测试书库。不要公开或随邮件附上真实工程、备份 ZIP、书库目录、稿件、合同、账号、密码、API 密钥或未脱敏的截图与日志。注意文件名、完整路径、批注、封面和近期作品也可能暴露身份。

- **疑似丢稿、覆盖或泄露**　先停止重复导入、覆盖和清理。保留原文件、备份与浏览器配置。如仍有未保存的文字，请先在本机另存可见稿件。通过 [feedback@writenewworld.com](mailto:feedback@writenewworld.com) 说明版本、平台和现象，等待进一步沟通。邮件不等于加密传输。敏感细节及可被利用的步骤请勿贴到公开讨论。
- **一般问题或建议**　用[反馈模板](https://github.com/littleboylinlin/New_World/issues/new/choose)写下操作顺序、预期和实际结果。写明网页版或桌面端、版本或提交号、系统和浏览器、界面与稿件语言。输入或排版问题请补输入法、窗口尺寸或缩放比例。如能用两章虚构稿复现，直接附短文本即可。

## 如何验证改动

使用独立浏览器配置和临时目录。需要桌面凭据时使用专用测试账户。每次只提交一组相关改动，说明影响、复现步骤、执行结果及未实测范围。界面改动附中英文小窗口截图。备份相关改动请在独立空库还原，并逐项核对原件、正文和附件。失败后保留旧文件。

| 范围 | 建议起点 |
| --- | --- |
| 安装与构建 | 使用 Node 24 和锁文件，运行 `npm ci` 和 `npm run build`。新文案同步修改两个 `locales/` 文件 |
| 规则或数据结构 | `npm run test:unit`。涉及存储时增加旧格式、失败回滚和中断用例 |
| 浏览器 | 准备 Playwright 对应浏览器与系统依赖。执行 `npm test`、`npm run test:webkit`、`npm run test:firefox`。只跑专项时先构建，再运行 `npx playwright test --project=chromium tests/writer-journey.spec.mjs --workers=1` |
| 官网及桌面 | 按[桌面候选版验收](docs/desktop-candidate.md)区分官网分流、Rust、Linux 调试程序和实际安装包 |

当前桌面新装走 Tauri，Electron v0.32.1 保留给旧库最终导出与迁移。网页数据按站点和浏览器配置隔离。旧版尚未确定停更日期。若要移除旧入口或旧格式读取能力，先说明受影响的版本、可用迁移路径、回退办法和各目标平台的实测结果，另行决定。参见[迁移记录](docs/tauri-migration.md)。

<a id="english"></a>

## Contributing to New World

[Quick start](README.en.md) · [Release notes](docs/releases)

**Protect your manuscript.** Issues, attachments and logs may be public. Reproduce problems in a fresh profile with fictional writing. Keep real projects, backup ZIPs, library folders, contracts, passwords, API keys and unredacted logs or screenshots out of issues and email. Check filenames, paths, cover art, annotations and recent works before sharing.

- If you suspect data loss, an overwrite or a privacy incident, stop repeating the operation. Preserve the files, backups and browser profile. Save any unsaved text separately if you can still see it. Email [feedback@writenewworld.com](mailto:feedback@writenewworld.com) with the version, platform and symptoms first. Email is not a secure transfer channel. Keep sensitive or exploitable details out of public discussions.
- For other problems or suggestions, use the [issue forms](https://github.com/littleboylinlin/New_World/issues/new/choose). Include the web or desktop version, OS, browser, interface and manuscript languages, steps, expected result and actual result. Mention input method, viewport or zoom where relevant. Two short fictional chapters are often enough.

**Validate a change.** Use isolated profiles, temporary folders and test accounts. Keep each change focused. Include reproduction steps, test results and untested platforms. Show small-window screenshots in both languages for UI changes. For backups, restore into an independent empty library and compare the text, originals and attachments. Preserve existing copies on failure.

| Area | Starting point |
| --- | --- |
| Build | Use Node 24 and the lockfile. Run `npm ci` and `npm run build`. Update both files in `locales/` for new UI text |
| Logic and storage | `npm run test:unit`. Include older formats, rollback and interruption cases for storage changes |
| Browsers | Install the matching Playwright browsers and OS dependencies. Run `npm test`, `npm run test:webkit` and `npm run test:firefox`. For a focused check, build first and run `npx playwright test --project=chromium tests/writer-journey.spec.mjs --workers=1` |
| Website and desktop | See the [candidate checklist](docs/desktop-candidate.md) for download routing, Rust, Linux debug testing and installer checks |

Tauri is the desktop path for new installations. Electron v0.32.1 remains the bridge for existing libraries. Web storage is scoped to the origin and browser profile. No end-of-support date has been set. Before proposing retirement of an older entry point or reader, document the affected versions, migration steps, fallback and results on each target platform. See the [migration record](docs/tauri-migration.md).
