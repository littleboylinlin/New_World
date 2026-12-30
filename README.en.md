# New World

[简体中文](README.md)

New World is a local workspace for long-form fiction. Organize original novels in one library and continuations by source work in the other. You can write without an account. Desktop and web libraries are separate. See the [release notes](docs/releases) for changes.

## Choose where to start

| Your situation | Recommended entry |
| --- | --- |
| Installing on a computer for the first time | Choose the **Tauri** installer for your computer on the [website](https://writenewworld.com/). [Check the platform, filename and checksum](#installation-and-verification) before running it. |
| Keeping an Electron library | Make a separate backup, then use [Electron v0.32.1](https://github.com/littleboylinlin/New_World/releases/tag/v0.32.1) for the [final export](#migrating-from-electron). [GitHub Latest](https://github.com/littleboylinlin/New_World/releases/latest) is reserved for the existing Electron update path. |
| Trying it out or using a phone | Open the [web app](https://writenewworld.com/app/). The library stays in this browser. Before clearing site data or changing devices, make a full ZIP in Settings → Backup & restore and confirm you saved the file. |

In some regions you may see the [network notice](https://writenewworld.com/notice). Access and downloads from actual mainland Chinese networks and other affected regions are **untested**. The platform links below depend on your network.

If you suspect data loss or a privacy incident, preserve the originals and avoid overwriting them. See [Reporting problems and contributing](CONTRIBUTING.md#english). Keep manuscripts, project files, backups and keys out of public reports.

## From first draft to submission

- **Start a book.** From an empty library, create a work with just a title, import a manuscript or check a library ZIP. Set the manuscript language per work under Work information, independently of the interface.
- **Bring a draft over.** Check the encoding and quotation marks in the original. For TXT or Markdown, use Preview chapters to add or remove breaks, refresh the preview and convert. Downloading the original gives you its original bytes. Recent works and shelf links look up the last edited version and chapter for each work.
- **Pick up the thread.** Expand the section in the chapter list for nearby text, the previous ending, linked states, foreshadowing and tasks. Follow a link back to the source or open Chapter map to filter records through this chapter. Nearby text follows your cursor. The previous ending and linked records come from local saves. Reload the recap if you change draft or chapter order. Opening a whole-work card or revealing author-written titles may expose later details.
- **Review a revision.** Open Draft handoff from the editor and select two saved versions. Only unique non-empty chapters with identical content and structure pair automatically. Pair other chapters manually and compare order and text. If another window edits either draft, refresh and compare again. Closing clears temporary pairs. The drafts stay unchanged.
- **Prepare a submission.** Review selected chapters for quotes, headings, blank lines, bylines and mixed UK/US spellings. Set exceptions per work or use double spacing in DOCX. Anonymous review copy removes work details and the cover, substitutes placeholders for illustrations and keeps chapter headings and text. DOCX and EPUB archives are checked before saving. For ordinary exports, review image descriptions for filenames. Check the text and final filename yourself for identifying details. PDF has no anonymous mode.
- **Hand off plain text.** When headings are already in the manuscript, select “TXT without added chapter titles” on export. New World can rejoin long lines split on import if you select all chapters of the converted draft and the complete text still matches the retained TXT original. Otherwise it keeps the current breaks and all your edits.
- **Protect your library.** Keep an independent copy and close old tabs before upgrading. Linked folders are now read-only. Check a library ZIP and run a trial restore before replacing your library. Larger backups may require a newer reader. See [Backup and restore](#backup-and-restore) and the [v0.34.0 release notes](docs/releases/v0.34.0.md#english).

## Smooth writing (v0.20.1)

The editor caret follows the current line's text size and theme. Typing on the same line uses smooth frame-by-frame following; clicks, navigation, undo/redo and line changes position it immediately. It hides for a selection or loss of focus. During IME composition it follows the native input position without changing the platform's selection. Window zoom, scrolling, fonts, images and table layout changes resynchronize its position.

“Settings → Appearance → Typewriter mode” is off by default. When enabled, typing and newlines keep the current line near the middle of the editor. Scrolling to browse pauses following until you type again. Caret transitions and centering respect the system's reduced-motion preference.

“Settings → Appearance → Smooth caret and typing” is on by default. Turn it off to use the system caret in the text and in every field; the change applies at once and is saved on this device.

Word counts, the chapter outline and search results update after a short pause. New World also saves periodically while you type. See [Saving and privacy](#saving-and-privacy). The [v0.20.1 release notes](docs/releases/v0.20.1.md) describe the original behavior.

## Local task workspace (v0.19.0)

v0.19.0 ships an offline task workspace. It needs no account and has no Todoist cloud sync or account system. Projects, subtasks, filters, recurrence, reminders while running, four shared views, comments, attachments, templates, completion statistics and structured JSON transfer integrate with work/chapter links and manual idea conversion.

**Back up in v0.18.1 before upgrading and keep that backup.** v0.19.0 upgrades IndexedDB v8 to v9, reads `.newworld` Schema 1/2/3 and writes Schema 3. Full-library backups use format 2 while the reader still accepts format 1. v0.18.1 cannot directly open v9, import Schema 3 or restore format 2; rolling back requires a pre-upgrade backup. Novel projects include only confirmed work-owned tasks; personal tasks and device preferences are excluded. See [task behavior, ownership, tests and limits](docs/tasks.md) and the [Schema 3 sample](docs/examples/雾港-创作任务.newworld). Local reminders are checked only while the app is running and the renderer is active. Background checks may be delayed; fully exiting, closing the browser or shutting down stops notifications. See the [v0.19.0 release notes](docs/releases/v0.19.0.md) for downloads and upgrade guidance.

## Native projects

Export a complete `.newworld` project from a work's shelf menu; import from the home or library page. Projects retain editions, sources, rich text, annotations, covers and related history. Imports are validated and previewed before a single atomic library transaction; conflicts can be skipped or imported as independent copies. Desktop file associations open the import flow.

Editing continues in the local library. Export again to save an updated project file; changes are not automatically written back. Existing manuscript exports remain available and do not carry complete project state. See the [format specification](docs/newworld-format.md) and [Schema 1 sample](docs/examples/雾港.newworld). v0.18.0 introduced IndexedDB v8; v0.19.0 upgrades it to v9 by adding task stores without rewriting existing works. Older apps cannot directly open the upgraded library; rolling back requires a pre-upgrade backup.

## Work information (introduced in v0.18.1)

v0.18.1 adds optional author, subtitle, multiline synopsis, tags and creative status to original and continuation works. Enter them during creation or use “Edit work information” from the work menu or details to update or clear them. Existing works receive no default author or status. TXT, Markdown, HTML, DOCX, PDF and EPUB exports offer three optional work-information switches, all off by default, using the existing converters.

v0.18.1 reads Schema 1 and 2, and writes Schema 2. Work information and safe, bounded unknown JSON extensions survive project round trips; unsupported structures are explicitly rejected. Older v0.18.0 only reads Schema 1 and cannot read Schema 2. That release used database v8 without rewriting existing records; see the [v0.31.0 release notes](docs/releases/v0.31.0.md) for changes to the story canvas format. See the [compatibility rules](docs/newworld-format.md), [Schema 2 metadata sample](docs/examples/雾港-作品信息.newworld) and [v0.18.1 release notes](docs/releases/v0.18.1.md).

## Installation and verification

The site selects downloads for your platform. This table uses the first Tauri release, v0.33.0, as an example. **The download links track the site's current manifest.** Check the release page and checksums for the exact version you receive.

| Platform | v0.33.0 filename and size | Download source |
| --- | --- | --- |
| Windows x64 | `New-World-Tauri-0.33.0-windows-x64-setup.exe`, 294.38 MiB | [China mirror](https://writenewworld.com/download/windows?from=mirror) · [GitHub](https://writenewworld.com/download/windows?from=github) |
| Mac with Apple silicon | `New-World-Tauri-0.33.0-macos-arm64.dmg`, 11.37 MiB | [China mirror](https://writenewworld.com/download/macos-arm64?from=mirror) · [GitHub](https://writenewworld.com/download/macos-arm64?from=github) |
| Intel Mac | `New-World-Tauri-0.33.0-macos-x64.dmg`, 11.77 MiB | [China mirror](https://writenewworld.com/download/macos-x64?from=mirror) · [GitHub](https://writenewworld.com/download/macos-x64?from=github) |

- **Windows x64** installs for the current account. v0.33.0 includes the offline WebView2 installer. You do not need Node.js. In PowerShell, run `Get-FileHash -Algorithm SHA256 -LiteralPath "file path"`.
- **macOS 13 or later** users can find their chip under About This Mac. In Terminal, run `shasum -a 256 "file path"`. After verification, open the DMG and drag the app into Applications before launching. Updates need a writable install location.
- **Check the source.** Compare the full SHA-256 value with `TAURI-SHA256SUMS.txt` on the matching release page, for example [the v0.33.0 checksums](https://github.com/littleboylinlin/New_World/releases/download/v0.33.0/TAURI-SHA256SUMS.txt). The [transition release](https://github.com/littleboylinlin/New_World/releases/download/v0.32.1/SHA256SUMS.txt) uses `SHA256SUMS.txt`. The v0.33.0 Windows installer lacks Authenticode signing. The Mac app uses a local signature and lacks Apple notarization. A checksum verifies file contents only. Stop if you cannot confirm the source, platform or checksum. Keep system protections enabled.

## Migrating from Electron

1. Use the same system account and library location. Save your manuscript, keep a separate backup and retain the original files. Reconnect external drives and finish any pending storage moves in the old app. Upgrade older versions to [Electron v0.32.1](https://github.com/littleboylinlin/New_World/releases/tag/v0.32.1) first. Its installers use the names `New-World-Setup-0.32.1-x64.exe` and `New-World-0.32.1-macos-<arch>.dmg`.
2. Opening the transition version triggers an export. If you keep writing, the final export must include those edits. Save and choose “Download and install the new version” in Settings → Updates & about. Electron verifies the installer, exports the latest library and quits. For a manual install, fully quit Electron and check for export errors before first opening Tauri. Closing a window can leave the app running. The in-app upgrade takes you to [Tauri v0.33.0](https://github.com/littleboylinlin/New_World/releases/tag/v0.33.0) first. Check your library there before updating again.
3. Tauri checks and imports the library on first launch. Check the work count, last paragraph you wrote, source files and preferences before continuing. If the system denies credential access, follow the prompt to re-enter credentials. Keep the original passwords for existing encrypted backups.
4. If the library looks empty, newer text is missing or verification fails, pause editing in both versions and keep both directories and backups. If the initial migration has not completed, close Tauri and export again in Electron. After migration, Tauri does not merge later Electron changes automatically. Leave database folders and temporary migration files intact. See [migration and recovery details](docs/tauri-migration.md#存储异常与恢复) in Chinese.

## Interface language

Tauri bundles Simplified Chinese and English on both Windows and Mac. An older Electron Mac installation may need to download a language pack on first launch. The web app uses your explicit website choice on the first visit and otherwise follows the browser. An existing app preference takes priority. Changing the interface language leaves work titles, chapter names and manuscript text untouched.

Select a language under Settings → General and apply it. The app tries to save your writing first. The web app requests only the selected language pack and caches it after verification. You can retry a failed download.

The app bar at the top of the window doubles as the title bar and can be dragged to move the window; the minimize, maximize/restore, and close buttons at the top-right are drawn by the app and show no system tooltip on hover. Zoom with `Ctrl` + `+`, `-`, `0`; fullscreen with `F11`. In full screen the top-right buttons become “Exit full screen” and close, and on macOS the app bar takes back the space of the traffic lights. Desktop libraries and browser libraries are stored separately; existing browser data remains accessible in the original browser and address.

## Appearance

"Settings → Appearance" sets the theme, English font, Chinese font and text size. Changes apply right away. The "Aa" button in the reading and editor toolbars opens a small panel for the theme, text size and English font; "More settings…" opens the full settings.

- Theme: Match system, White, Dark, Beige, or Soft Paper (introduced in v0.28.0), applied to the whole app. The default follows the system's light or dark mode. The app bar doubles as the window title bar and stays dark in every theme.
- English font: Times New Roman (default), Georgia, Lora, Inter or System Sans. Lora and Inter ship with the app and work offline; their licenses are in `src/fonts/` and in `licenses/` of the build.
- Chinese font: Auto (default; Song with serif English fonts, otherwise Hei), Song, Hei or Kai, using the fonts installed on the system. Chinese characters, which the English fonts do not contain, use the chosen Chinese font.
- Text size: shared by reading and writing, 14 to 28 px, with a reset to the default.
- Layout: line spacing (compact, standard, relaxed), paragraph spacing (none, standard, wide), a two-character first-line indent, and text width (narrow, standard, wide).
- Spell check: off by default. When on, only the English spelling of the chapter text is checked; titles and form fields are not. Right-click a marked word to pick a suggestion or add it to the dictionary. The Windows app ships US and UK English dictionaries, so it works offline and never downloads one on its own. Other Chromium `.bdic` dictionaries can be imported in the settings or downloaded from an https link you enter (the file name must match the one in Electron's `hunspell_dictionaries.zip`, such as `fr-FR-3-0.bdic`). The link itself must be https; if the server redirects to plain http the download still completes, with a warning to check the source. Added dictionaries are used together with the built-in ones and can be removed at any time, which deletes the file right away; macOS uses the system spell checker and the web version the browser's.

Appearance is saved on this device. On the desktop it moves together with the library storage location, and the chosen theme is also kept in `NewWorld-appearance.json` so the window opens with the matching background instead of flashing light first. Exported DOCX and PDF files and printing always use black text on white paper with the fonts of the export style; EPUB fonts and colors are controlled by the reader.

## Running

Node.js 22.16 or newer is required. CI runs on Node.js 24.

```sh
npm ci
npm run dev
```

Open the local address printed in the terminal in a browser. `npm run build` produces a static site that can be hosted over HTTPS; `npm run preview` serves the production build locally.

## Version updates and browser storage

- **Desktop updates.** Find your running version and release notes in Settings → Updates & about. Electron retains its GitHub Latest and mirror `latest.json` update path. v0.32.1 offers a separate migration to the first Tauri release. Later Tauri updates check a signed `tauri-update.json` feed and match your platform. Mac uses a DMG for initial installation and a signed app archive for updates. If source or signature checks fail, keep the existing app, record the error and retry.
- **Web updates.** The app checks its own site's `version.json` on launch and when the tab becomes visible again. Save your manuscript before reloading into a new build. Update checks on either platform do not require uploading your writing.
- **Offline writing.** Open the web editor while connected. The app tries to preload it when idle unless data saving is enabled. If you lose your connection on first opening a work or the editor fails to load after an update, reconnect and choose “Reload and retry”. Keep your library and the existing work. Avoid refreshing or closing the tab offline. Use the desktop app for extended offline writing.
- **Browser storage.** The web app requests persistent storage at launch. Check the result under Settings → Storage. Clearing site data still deletes the browser library. Other browsers, site addresses and the desktop app each have their own library.
- **Importing files.** Before storing a source file or a project with binary resources, the web app tests file storage in a separate temporary database. If the browser refuses, keep your originals and check permissions or try a regular window. You can cancel the remaining batch. If a save could not be confirmed, check your library first. Retrying pending files checks for existing originals with identical contents.
- **Folder protection.** Older tabs may still write to a connected folder. Copy your files to a separate location, save your writing and close or update every older tab before upgrading. The new version reads supported folders on request. Preview each file and import an independent copy when versions conflict. Settings → Storage also lets you save a new project copy, import a single project or disconnect. Your edits do not automatically update external files. With a native browser save picker, saving a copy requires an empty destination. A shelf export can replace a nonempty project only for the same work, after a preview and confirmation. Prefer a new filename and avoid simultaneous writes from other programs.
- **Backup reminders.** Settings → Backup & restore shows separate dates for generating a project, generating a library ZIP and checking a library ZIP. By default you get a reminder after seven days without a full ZIP. Exporting one work or inspecting a different backup leaves that clock unchanged. Confirm your download completed. Test a restore in a separate, empty environment and check the contents.

## Reading and editing

A work page in the original library switches between the **original file** and each **edited version**. Convertible original files use "Convert to manuscript" to create an independent body of text; PDFs use "Extract text as manuscript". Works in any format can also get a new blank manuscript. "Save as independent version" copies the current chapter and text so you can try a different approach.

After importing a source work into the continuation/imitation library, each work gets a project. The project's "Continuations" list creates and opens independent continuation drafts; the "Sources" list reads, downloads, and adds files for the same source work. When needed, choose "Continue from this source" on the source reading page. Source works and manuscripts imported by older versions appear directly in the corresponding lists, and previously standalone drafts can add sources within their project.

- The chapter table of contents supports creating, renaming, moving up/down, switching, and confirmed deletion, and shows each chapter's word count. Above the text, chapter and whole-book counts are shown. The chapter title can be used for navigation; counts follow word processors: each Chinese character or Chinese punctuation mark counts as one, each English (or other space-separated) word counts as one, and mixed text adds both.
- The editor provides paragraphs, headings, bold, italic, underline, lists, quotes, horizontal rules, and local images. Native browser selection, clipboard, and Chinese IME input are supported.
- `Ctrl / ⌘ + S` saves, `Ctrl / ⌘ + F` finds within the chapter, `Ctrl / ⌘ + B/I/U` toggles inline styles, `Ctrl / ⌘ + Z` undoes, `Ctrl / ⌘ + Shift + Z` redoes. Find matches literally and can replace one or all occurrences. Undo history belongs to the current chapter's editing session.
- "Reading mode" keeps the table of contents and find; editing can be restored with "Edit text". At phone widths the chapter list can be expanded and the toolbar scrolls horizontally.
- Reading mode and text previews of original files let you select text to add annotations, with lightweight inline previews or color highlights, hover previews, click-to-pin, multiline editing, deletion, and persistence after reopening. Overlapping ranges retain every annotation. PDF canvas previews are currently unsupported; source or formatting changes invalidate old anchors and display a notice. See [Reading annotations](docs/reading-annotations.md).
- "Focus" hides the chapter list, the buttons around the text and the footer, leaving only the chapter; the toolbar fades until pointed at. Press `Esc` or click again to leave; leaving the page also ends it.
- Right-click a chapter in the chapter list to add, rename, move or delete chapters.
- Page navigation, chapter switching, dialogs, and notices have transition animations. Animations are skipped when the system's "reduce motion" is enabled.

## Work cards

Each work card on the shelves shows the cover with the title below it. Click the arrow next to the title, or right-click the card, to open, rename, change the cover, archive or delete the work.

- The default cover is drawn from the title. "Change Cover…" uploads a PNG, JPEG, WebP, GIF, AVIF or BMP image (up to 32 MB), kept locally at full quality without compression; "Use Default Cover" switches back.
- Custom covers are saved and restored with backups.

## Quick notes

Jot an idea down the moment it comes, and pick it up later while writing.

- Desktop: press the global shortcut anywhere (`Ctrl + Alt + N` by default, `⌃⌥N` on a Mac) to open a small window. `Enter` saves, `Shift + Enter` adds a line, `Esc` closes. "Settings → Quick capture" switches it to `Ctrl + Shift + Space`, `Alt + Shift + N` or off, and warns when another app already uses it. The tray menu, the right-click menu of the Windows taskbar icon and the Mac Dock menu open it too.
- Web: press `Ctrl + Alt + N` on a New World page to open the quick note dialog.
- A note is linked to the work opened most recently, or to none. "Notes" on the home page lists every note with unused ones first; mark them used, link them to another work, copy them, or delete them (with undo).
- "Notes for this work" sits under the chapter list and stays beside the text as it scrolls. "Insert" puts a note at the cursor and marks it used, and a new note can be written there too; the "Notes" toolbar button shows how many are unused and folds the list.
- On the desktop, right-click selected text to "Save as Note". Notes are saved and restored with backups.

## Desktop menus

- Tray menu: Quick note, New novel, Recent Works (up to 5), Notes, Back Up Now, Open Folder, Settings, Show New World and Quit completely.
- Text right-click menu: spelling suggestions and Add to Dictionary, Cut, Copy, Paste, Select all, and Save as Note.

## Writing stats

The home page shows writing stats below the library lists: a heatmap that records words per day, plus cards for the day streak and total words.

“Reminders and tasks” on the home page lists tasks that are overdue, due today, or due or reminding within the next 7 days, up to 8; “View all” opens the rest on the task page. Tick one to complete it (with undo). A task linked to a work opens that chapter and passage; any other task opens its details. On wide windows the card takes a column of its own on the right. “Recent projects” switches between a list and covers, remembered on this device.

- The heatmap covers the past year; each square is one day, and darker means more written that day. Pointing at a square or focusing it with the arrow keys shows that day's date and word count; days with no writing show "No writing", and today is marked separately.
- Counts follow the editor: each Chinese character or Chinese punctuation mark counts as one, and each English (or other space-separated) word counts as one. A day is credited only when a save increases the word count; deleting or editing text never subtracts.
- The day streak counts back over consecutive days with writing, starting today (or yesterday if today has none yet); total words is the sum across every chapter currently in the library.
- Writing days are global history stored separately, so deleting a work or emptying the trash never erases them. At phone widths the heatmap scrolls horizontally, colors follow the White, Dark and Beige themes, and animations are skipped when the system's "reduce motion" is enabled.

## Trash

Deleting a work, a continuation project's source, an edited version, or a chapter moves the content to the trash. The notice at the bottom of the page right after deletion can undo it directly. "Trash" in the header lists deleted content, which can be restored to its original place, permanently deleted, or emptied all at once.

- Trash keeps deleted items indefinitely without automatic expiration until you restore them or permanently delete them after secondary confirmation. Trashed content still occupies local storage.
- Restored chapters return to their original order. When restoring an edited version whose name already exists, "restored" is appended to the name.
- If the owning work or version was also deleted, restore it first. If the same source file was re-imported after deletion, delete the newly imported copy first.

## Archive

Every work card's menu has "Archive". Archived works disappear from the original and continuation/imitation libraries and the home counts but keep everything; the notice at the bottom of the page can undo it. "Archive" on the home page and "View archive" beside each library list show all archived works, which can still be opened, edited and exported, moved back to their library with "Unarchive", or deleted to the trash.

## Version history

Since v0.15.1, complete pre-edit chapter and idea revision snapshots (`revisions`, deduplicated compressed `revisionBlobs`, and `ideaRevisions`) are recorded automatically in a strict IndexedDB transaction before AI edits or restorations, along with persistent per-client AI cumulative-loss baselines (`aiBaselines`) to catch gradual content loss across edits or restarts.

- Open “⋯ → History” in the editor or history on Ideas to preview snapshots, restore an older version (automatically backing up the current text first), or prune older revisions after confirmation.
- Permanently deleting a work or emptying the trash cascades safely to unreferenced revisions and baselines using reference counts.

## AI assistance and local integration

- **Built-in AI services (v0.27.0)**: Connect your own API endpoints and keys in “Settings → AI integration” (`OpenAI Chat Completions`, `OpenAI Responses`, `Anthropic Messages`, and `Gemini`). Save multiple profiles, assign different profiles to polishing, asking, proofreading, and summaries, and import or export profiles without keys. On desktop, keys are encrypted in the system keychain; on the web, keys stay unsaved unless you opt in on that device. Requests go only to your configured endpoint, with a confirmation prompt before first use.
- **In-editor and web-pane assistance**: Select text to polish, rewrite, expand, shorten, change tone, or ask questions; proofread a selection or chapter; or summarize a selection, chapter, or the whole book (caching per-chapter summaries locally so unchanged chapters are skipped). Polishing, rewriting, and proofreading open in a side-by-side diff view where you can accept all, accept or reject individual changes, insert below, or discard, saving a pre-edit revision snapshot first. On desktop, web panes can also summarize the selection or page into ideas or tasks.
- **Writing styles library**: Create, edit, import, and export writing styles, summarize a style from sample chapters, assign default styles per work, and carry styles in full-library backups (v0.27.0).
- **Local AI integration API (`v1`)**: Desktop settings offer an optional loopback-only HTTP JSON API (off by default) for external local tools with per-client Bearer tokens, granular permissions and work scopes, mandatory manual confirmation for deletions and major reductions, and local audit logs; see `AI_INTEGRATION.md`.

## Story settings

Open **Story settings** from the editor toolbar to work on a local whiteboard in a separate window or web tab. Double-click to add a card and drag from its edge to draw a connection. Cards support custom tags and fields, body text and chapter links. Arrange cards, text, images and frames, then use the card list to locate a card by name or alias. The canvas remembers your layout and view. Restore deleted cards from Trash.

## Foreshadowing

Open **Foreshadowing** from the work menu to keep track of clues, promises, and details that need to stay consistent. Enter a title to start and fill in the rest later. An entry can link to multiple chapters for its setup and payoff, with a note or excerpt for each location. The editor's **Clues** tab shows the entries linked to the current chapter.

Entries save automatically and travel with full-library backups and single-work `.newworld` projects. Manuscript exports omit them.

## Backup and restore

"Settings → Backup & restore" packs both libraries, every edition, the original files, custom covers, the trash, quick notes, story canvases, writing stats, chapter and idea revision history, writing styles, AI cumulative-loss baselines (`aiBaselines`), and all task data (including projects, labels, templates, filters, completion history and attachments) into one `.zip` file.

- Back Up Now: the desktop app saves to the backup folder; the web version downloads the file.
- Desktop backups run daily by default. Choose weekly or off in settings. Due backups run while the app is open. A completely empty library is skipped. Tasks, discarded items and writing stats still count.
- If a previously used settings or encryption record goes missing, saving backups and replacing the library pause. Preserve existing files, restore the settings and choose “Reload backup settings”. You can still run Check Backup.
- Automatic and pre-restore backups each default to 10 copies. Choose 5, 10, 20 or unlimited. An automatic rotation checks both the old file it would remove and a second previous copy against the bytes recorded by this profile. Missing records, modified files and pre-existing excess can leave extra copies. Review the list before confirming manual cleanup. Manage manual backups separately.
- Backup location (desktop): `New World Backups` in Documents by default; choose another folder, go back to the default, or open the folder.
- Encryption: none, or a password (AES-256, which tools such as 7-Zip can open). The desktop app keeps the password encrypted with the system keychain, so automatic backups are encrypted too; the web version asks for a password with each backup. A forgotten password cannot be recovered.
- Check Backup accepts a library ZIP or a single `.newworld` project. A successful check verifies the archive. Run Trial Restore writes decrypted records from an eligible ZIP to a temporary local database, reads them back and deletes the database. Leave enough space and wait for confirmation. Cleanup is retried on reopening after interruption. Save Handover records counts and the outcome without titles, filenames, manuscript text or passwords.
- Restore from Backup asks before replacing the library. On desktop, the current library is backed up in the backup folder. On the web, a nonempty library gets a checked local safety copy. Download it before clearing site data. Protection failure or concurrent changes stop replacement. For a move, verify the saved ZIP on the target device too.
- v0.34.0 reads formats 1–6 and segmented format 7. New manifests up to 64 MiB keep format 6. Larger ones up to 128 MiB use an index and 8 MiB parts. Older builds cannot read the latter. Keep your original ZIP. For an oversized old manifest, choose Check Backup, save a segmented copy using the original password for encrypted archives or your current backup settings for plain ones, then select the new file and run a trial. ZIP and unpacked totals are each limited to 2 GiB, with at most 10,000 entries, 256 MiB per resource and 16 MiB per task asset. If you exceed a limit, keep the archive and export works individually from a readable library.
- v0.30.0 writes backup format 3, packing AI cumulative-loss baselines (`aiBaselines`) and restoring them together; it continues reading formats 1 and 2 (format 1 keeps existing tasks; legacy formats 1 and 2 without `aiBaselines` clear local baselines to empty instead of attaching mismatched local baselines to restored chapters). Older apps reject format 3; keep a pre-upgrade backup if you might roll back.
- v0.31.0 writes full-library backup format 5 and reads formats 1–5. Format 5 includes story canvases and local AI conversations. See the [v0.31.0 release notes](docs/releases/v0.31.0.md) for compatibility and rollback details.
- v0.32.0 writes full-library backup format 6 and reads formats 1–6. Format 6 includes foreshadowing. See the [v0.32.0 release notes](docs/releases/v0.32.0.md) for upgrade and rollback details.
- Local-only data such as appearance, language, storage location, AI service configurations, API keys, and chapter summary caches are not included in backups.

## Format support

"Edit" means an original file can be converted into an independent manuscript. "Export" means a manuscript can produce a new file in that format. Downloading the original file is a separate operation that preserves the imported file name and bytes.

When exporting you can select chapters and preview the first selected one. PDF, DOCX, and HTML default to a standard black-on-white style, with compact and relaxed alternatives. TXT keeps paragraph spacing and Markdown keeps headings, lists, and other markup; both offer text previews. EPUB exports EPUB 3 (one file per chapter, with cover, local illustrations, title/author/language/unique identifier, and `toc.ncx` for older readers); fonts and colors are controlled by the reader.

| Format | Import original file | Original file preview | Convert to manuscript | Export manuscript | Known limits |
| --- | --- | --- | --- | --- | --- |
| TXT | Yes | Text | Yes | UTF-8 TXT | Manually switch between UTF-8, GB18030/GBK, Big5, UTF-16 LE/BE, and Windows-1252. Long paragraphs are split into chapters; export simplifies rich text and images to plain text. |
| Markdown | Yes | Source | Yes | Markdown | Keeps common headings, lists, quotes, and styles. Export simplifies underlines, images, and complex tables. |
| HTML | Yes | Body text | Yes | Standalone HTML | Converts common structure and embedded raster images; strips scripts, web styles, and remote resources. |
| RTF | Yes | Body text | Partial | — | Supports text, Unicode and common ANSI encodings, and basic inline styles. Images, complex lists, and tables stay in the original file. |
| DOCX | Yes | Body text | Yes | DOCX | Common text styles, headings, lists, tables, and decodable embedded images. Pagination, footnotes, headers/footers, revisions, and complex layouts may be simplified. |
| DOC | Yes | — | — | — | Stores and downloads legacy Word original files. |
| ODT | Yes | Body text | Partial | — | Extracts headings, paragraphs, basic lists, tables, common styles, and package images. Page layout, repeated cells, and complex styles may be simplified. |
| EPUB | Yes | Text in reading order | Partial | EPUB 3 (with `toc.ncx`) | Import converts chapters, common styles, and package images while fixed layout, external resources, and DRM content stay in the original file; export builds per-chapter e-books with metadata, cover, and local illustrations. |
| PDF | Yes | Page-by-page render | Partial | Desktop saves PDF directly; web uses print-to-save | Extracts readable text; order may need adjustment. Scans need OCR first, encrypted files need unlocking. Export re-paginates. |
| MOBI, AZW3 | Yes | — | — | — | Stores and downloads original e-book files. |

Single-file import is capped at 128 MiB, PDF preview and conversion at 64 MiB, individual text parts of regular text and compressed documents at 16 MiB, and RTF at 8 MiB. Each embedded PNG, JPEG, GIF, or WebP image is capped at 4 MiB, with a 24 MiB total for converted images. For oversized books or corrupted/encrypted files, the app reports the limit and keeps the original file.

## Saving and privacy

The editor schedules a save after about 500 ms of inactivity or five seconds from the first unsaved edit, whichever comes first. It also attempts to flush changes when you switch chapters or leave the window. An active IME composition, a previous write, browser throttling or slow storage can delay completion. Wait for Saved before closing. Save status is visible. When saving fails (such as when storage is full), the last committed content and current in-memory changes are kept, and the failure banner offers Retry and Export this chapter directly while demoting Discard unsaved changes behind secondary confirmation. Editing the same chapter from different pages raises a conflict notice; you can save as an independent version. If the browser or device is force-quit, uncommitted input may need to be re-entered.

The current library uses IndexedDB v15. The v0.31.0 release used IndexedDB v14 for story canvases, their trash records and local AI conversations (v0.19.0 adds task stores in v9, v0.21.0 adds a trash deletion-time index in v10, and v0.27.0 adds writing styles in v11). Historical upgrade rules: IndexedDB v4 adds a global `writingDays` store alongside the works, files, edited versions, chapters, and trash stores; v3 libraries upgrade automatically on open. The trash store was introduced in v3, and upgraded libraries require v0.5.0 or newer to open. The two libraries are isolated by composite keys, and source files are deduplicated per library by SHA-256. Manuscripts and sources are stored separately; deleting a work moves its local copy, edited versions, chapters and story cards to the trash in a single transaction. The desktop version uses a fixed local directory and app address; web data is isolated by browser profile and site address. Clearing browser site data also deletes that browser's library.

Import, conversion, editing, and export all happen locally. Illustrations are stored in manuscripts; HTML import and rich-text paste strip executable content and remote addresses.

## Engineering and verification

Built with Vite, TypeScript, and Tiptap/ProseMirror. The editor uses a structured chapter model independent of source formats; format conversion, persistence, and export are maintained under `src/documents/`. Build output includes third-party license and attribution files. The local recap and chapter map use existing story cards and chapter links.

```sh
npm ci
npx playwright install --with-deps chromium firefox webkit
npm test
npx playwright test --project=firefox --workers=1
npx playwright test --project=webkit --workers=1
```

CI runs four Chromium shards, two WebKit shards and the Firefox key paths. Local test commands still run each full selection. Use `npm run test:unit` to run just the Node suite.

Playwright runs against the production build and covers legacy library migration, format conversion and source verification, chapter management, IME composition, copy/paste, save failures, concurrent conflicts, reopen recovery, and phone viewports. CI keeps screenshots and exported files for public test samples. An existing Chromium can be used via `CHROMIUM_PATH`.

Update checks are tested against controlled release metadata and failures. Website tests use a local manifest and simulate regional routing to the mirror and GitHub. Actual regional downloads and installer behaviour need separate evidence.

Use `npm run desktop` for Electron. The transition installers use `npm run build:windows` or `npm run build:macos`. The Electron channel uses `release.json`, `package.json` and the corresponding lockfile. Use `npm run desktop:tauri` or `npm run build:tauri` for Tauri. Its version comes from `src-tauri/tauri.conf.json`. The native suite `npm run test:tauri` requires the matching platform's installation and test configuration.

Before distributing a release, use the [desktop candidate checklist](docs/desktop-candidate.md) to match the browser, Electron and Tauri evidence to one commit. Check the final candidate files and installation separately. See [the migration guide](docs/tauri-migration.md#发布顺序) for the two release channels and [the release notes](docs/releases) for past changes.

Interface copy lives in `locales/zh-CN.json` and `locales/en.json`. The build checks that keys and interpolation parameters match, then generates standalone language packs and a verification manifest. Windows and Tauri desktop packages bundle or embed both language packs alongside the manifest, while manifest-only builds download and verify only the selected language; after changing copy, update both source files and ship them with the next release.

## License

New World is released under the [GNU General Public License v3.0 or later (GPL-3.0-or-later)](LICENSE). You are free to use, modify, and distribute it; if you distribute a modified version, you must make its source code available under the same license. Third-party dependencies and fonts keep their own licenses.
