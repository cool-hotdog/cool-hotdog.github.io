# James Liang · Cool Hotdog

个人主页与 Obsidian 公开笔记库：[中文首页](https://cool-hotdog.github.io/) · [English](https://cool-hotdog.github.io/en/) · [公开笔记](https://cool-hotdog.github.io/notes/)

## 网站结构

| 路径 | 内容 |
| --- | --- |
| `/`、`/en/` | 双语主页，学习方向、精选笔记和最近更新 |
| `/projects/`、`/en/projects/` | 暂不展示项目；旧地址跳转到对应语言的首页 |
| `/about/`、`/en/about/` | 自我介绍与学习方向 |
| `/notes/` | 单一 Quartz 知识库，笔记保留原语言 |
| `/practice/` | 课件练习：上传课件、笔记、试卷生成选择题并批改，由后端出题 |

展示页由 `site/render.mjs` 生成，文案集中在 `site/content.mjs`。笔记使用锁定版本的 Quartz 5；来源、提交和许可证见 `quartz-engine/UPSTREAM.md`。`dist/` 是构建输出，不提交。

视觉设计采用暖白纸面、森林绿与少量赤陶色，搭配中文宋体/英文衬线标题、原生系统正文和代码字体。首页的节点插图和标识均为可维护的 SVG。支持手机、键盘操作、减少动画偏好和明暗主题。

## 本地运行

安装 Node.js 24 或更新版本，然后：

```bash
npm ci
npm run setup
npm run preview
```

浏览器打开 `http://localhost:4321`。只修改展示页无需访问 Obsidian；仓库中的 `content/` 已包含公开笔记快照。

## 从 Obsidian 发布

网站通过本地插件 `quartz-engine/plugins/chinese-callouts/` 支持中文提示块类型：`> [!工具和环境]` 显示为以“工具和环境”为标题的 note 提示块；`[!警告]`、`[!提示]` 等常见名称使用对应样式。已有标题、折叠符号和元数据保留，英文类型、代码示例和高亮语法保持现有行为。插件仅在构建时转换，不改写 Obsidian 笔记。

### 自动发布（Mac）

本地 Obsidian 插件「个人网站发布」把 `James-Vault` 中的公开笔记及引用附件同步为完整网站快照。源目录内任意内容、文件或文件夹的增删、移动、重命名都会触发检查；停止操作约 15 秒后扫描一次，启动时检查一次，运行期间每 60 秒补查遗漏事件与 iCloud 更新。只有公开快照发生变化才构建和推送；私人笔记的普通编辑和空目录调整不创建网站提交。

笔记首页与目录导航根据公开笔记的实际相对路径生成，不使用固定课程分类，不展示只有私人笔记的目录。移动或重命名后旧页面撤下，新网址对应新路径；搜索、图谱、反向链接、站点地图、精选与最近更新均从新快照重建。iCloud 冲突副本（原文件存在、文件名以「空格+数字」结尾的笔记）自动跳过并记录在发布日志中，不会作为重复页面上线。插件不改写笔记正文；整理目录时请让 Obsidian 更新内部链接，无法解析的引用继续按下方规则处理。

插件首次运行会在源目录创建不公开的 `.homepage-publisher-source.json` 身份标记，并把标识保存到插件设置。源目录及父目录在当前 Obsidian 仓库内移动或改名后自动跟踪，关闭应用期间的移动也能在下次启动时重新定位。源目录缺失、移出仓库或存在多个相同身份副本时暂停发布并保留网站；在「设置 → 个人网站发布 → 公开笔记源目录」选择目录并点击「保存并检查」可重新绑定。身份标记和其他隐藏文件不导出。

发布先在本机 `.local/` 创建候选快照，验证构建、公开范围和站内链接，确认源文件在处理期间没有变化后才替换正式公开导出、提交和推送。失败保留上一份有效导出与线上网站，网络失败自动退避重试；发布期间的新修改排队检查，不并发运行。无变化时不重复构建、提交或推送，之前未成功推送的提交仍会重试。可通过命令面板的「个人网站发布：查看自动发布结果」查看输出，日志保存在 `.local/auto-publish.log`。状态中的「已推送，等待网站部署」仅表示上传成功，网站在 GitHub Pages 部署完成后更新。

插件源码在 `integrations/obsidian-homepage-publisher/`。将 `main.js`、`source-root.cjs` 和 `manifest.json` 安装到当前打开笔记库的 `.obsidian/plugins/homepage-publisher/` 后启用；修改 `integrations/` 下的源码后必须重新复制这三个文件到安装位置并重载插件，否则 Obsidian 运行的仍是旧版本。网站项目必须放在 iCloud Drive 等云同步目录之外（如 `~/Developer/homepage`），否则 `.git`、依赖目录和发布锁会被云同步竞争破坏。`data.json` 的 `projectPath` 为网站项目绝对路径，`sourceFolder` 为源目录相对路径，`sourceId` 为自动生成的身份，`debounceSeconds` 默认为 15，`reconcileSeconds` 默认为 60。插件将当前源路径显式传入发布程序，并同步更新本机 `notes.local.json`。Mac 上的 Obsidian 需要保持运行，上传和部署需要网络。

底层发布程序要求使用 `main` 分支、暂存区为空、网站代码没有未提交修改。只提交 `content/` 中经过验证的公开快照，其他未跟踪文件不会一起上传。可运行 `npm run notes:publish -- --check`，在临时目录完成验证后更新本机公开导出，不提交或推送。构建和验证程序支持 `HOMEPAGE_CONTENT_DIR` 与 `HOMEPAGE_DIST_DIR` 环境变量，用于检查候选快照，默认仍使用 `content/` 和 `dist/`。

### 手动同步

在本机新建 **不提交 Git 的** `notes.local.json`，填写自己的 Vault 绝对路径：

```json
{ "vaultPath": "/absolute/path/to/your/Obsidian-Vault" }
```

也可以使用环境变量 `OBSIDIAN_VAULT_PATH`，其优先级更高。无需把整座 Vault 放入这个仓库。

在需要公开的笔记顶部加入 YAML：

```yaml
---
title: CPP刷题经验
publish: true
featured: true
tags: [cpp]
description: 这篇笔记的简短介绍。
---
```

只有 **布尔值** `publish: true` 会被导出。`publish: "true"` 不会发布；`draft: true` 优先阻止发布。`featured`、`description` 为可选项。可设置 `created`、`modified` 或 `updated`，否则使用本地文件修改时间。

```bash
npm run notes:sync
npm test
npm run build
npm run verify
```

检查 `git diff -- content`，确认公开内容后提交并推送。同步仅替换 `content/` 的公开快照；不批量更改原 Vault。GitHub Actions 使用这份快照，无法读取本机的私人笔记。

- `[[笔记]]`、`[[笔记#标题|显示文字]]` 和公开笔记嵌入保留关联；重名时请用 Vault 相对路径。
- 指向未公开笔记的普通链接转为显示文字，并在本地提示。未公开笔记嵌入会停止同步。
- 只复制公开笔记实际引用的图片、PDF 等附件；`.obsidian`、隐藏目录、`Templates` 和符号链接不导出。
- Obsidian 的 `%% 注释 %%` 不公开；代码块中的链接样例不作为实际链接处理。
- 缺失附件、重名链接、网址冲突或 Vault 读取失败时停止同步，保留上一次有效快照。
- 复杂 HTML 嵌入、Canvas、Bases 和执行脚本不支持发布；公式、代码、Markdown 图片/PDF、双链已通过集成测试。

撤下笔记：将 `publish` 改为 `false` 或删除该字段，重新同步、检查、提交并推送。未被其他公开笔记引用的附件会随之撤下。**公开仓库的 Git 历史仍保留曾发布的内容**，因此发布前应确认笔记和引用附件适合公开。

首页精选和最近更新从公开清单自动生成；搜索、反向链接和图谱仅包含构建后的公开内容。

## 部署与验证

### 访问统计

主页、关于页和全部公开笔记及目录页共用 [GoatCounter](https://www.goatcounter.com/) 统计，页脚显示全站访问与本页访问。账户地址由 `site/analytics.json` 的 `goatcounterEndpoint` 配置，目前为 `https://coolhotdog.goatcounter.com/count`。公开计数统一使用固定的 `counterStartDate: "2026-10-25"`，对应此账户启用日，不使用滚动日期或随机参数规避服务缓存。中文与英文地址分别统计本页访问，贡献到同一账户的全站总数；查询参数与锚点不拆分计数。

站长需在 GoatCounter 的 **Settings → Site settings** 中开启 **Allow adding visitor counts on your website**，公开计数接口才会返回数字；不需要公开整个统计后台。账户的登录、邮箱和密码不放入网站代码，公开计数无需 API 密钥。

统计仅在 `https://cool-hotdog.github.io` 上启用，本地预览、其他域名、404 和旧地址跳转页不计数。加载中有文字提示，脚本失败、公开计数未开启、数据异常或超过 8 秒未响应时显示“统计暂不可用”，正文照常显示；有效的部分计数保留，不用 0 或本地缓存冒充成功返回的数字。不自动重试上报，以免重复记录访问。

新页面的公开接口可能返回 HTTP 404 与零值 JSON，表示尚无可用的页面计数；即使后台随后记录了访问，这个结果也可能被服务缓存数小时。只在这种明确的响应下显示“本页统计更新中”，保留正常的全站数字，不伪造本页访问量。403、5xx、无效 JSON 和请求超时仍按真正故障处理。固定的启用日起始范围在全站和本页查询中保持一致，后台记录与公开计数的缓存更新是两个环节。

默认按 GoatCounter 的会话口径去重，同一会话刷新同页通常不会重复增加，不能将其称为逐次页面加载量或实际人数。公开计数最多缓存四小时，刷新后数字未立即增加不代表上报失败；核验上报应查看账户后台，正常处理约需 10 秒。后台可查看时间、页面与来源等报表。详见[会话说明](https://www.goatcounter.com/help/sessions)与[公开计数说明](https://www.goatcounter.com/help/visitor-counter)。

GoatCounter 数据从新接入后开始，不继承不蒜子历史数字。公共页面向 GoatCounter 发送页面路径、标题、来源及其官方客户端收集的请求信息。官方客户端保存在 `site/assets/goatcounter-count.js`，与网站同源加载；来源、Git blob 标识及 ISC 授权见文件头与 `goatcounter-LICENSE.txt`，更新时一并核验。接入入口为 `site/stats.mjs`、`site/assets/stats.js`，笔记页由 `scripts/build.mjs` 在构建时插入同一套页脚。

GitHub Pages 使用 `.github/workflows/deploy.yml`：拉取请求运行测试、构建与站内链接验证；合并至 `main` 后部署 `dist/`。Pages 设置中的 Source 应为 **GitHub Actions**。旧 `/about-cn.html` 自动跳转到中文关于页。

`npm test` 检查公开筛选、撤下、失败保护、链接/附件解析，并以独立临时笔记验证 Quartz 公式、代码、标题链接、图片和 PDF。`npm run verify` 检查所有生成页面的站内链接/资源及公开搜索清单。

若需要回滚，恢复 Git 中之前的提交并推送即可触发重新部署。更新 Quartz 时同时更新 `UPSTREAM.md` 和锁文件，再运行全部验证；不要混用 Quartz 4 的配置方式。

## 设计参考

参考页面的组织方式与阅读体验，重新编写本网站的视觉和代码：

- [Anthony Fu](https://github.com/antfu/antfu.me)：克制的个人入口与项目组织。
- [Jacky Zhao](https://github.com/jackyzha0/jackyzha0.github.io)：主页与持续更新的知识库连接。
- [Brittany Chiang](https://github.com/bchiang7/v4)：清楚呈现项目内容与个人贡献。
- [al-folio](https://github.com/alshedivat/al-folio)：为未来学术经历、研究成果留出扩展空间。

详细参考调研见 [docs/design-references.md](docs/design-references.md)。

## 课件练习 `/practice/`

页面在 `site/practice.mjs`，浏览器端在 `site/assets/practice/`，pdf.js 与 KaTeX 放在 `site/assets/vendor/`（构建不需要额外依赖）。浏览器把 PDF 页面转成图片交给后端，页面上不出现任何 Key。

后端是 `server/practice-server.mjs`，部署在 VPS 上，用环境变量 `PRACTICE_API_KEY` 读取 Key（绝不入库），经 Cloudflare 临时隧道对外。`site/assets/practice/config.json` 的 `apiBase` 是隧道地址；**隧道重启后地址会变，需要更新这里并推送**。每日 token 上限用 `PRACTICE_DAILY_TOKENS` 调整。

后端核心在 `server/app.mjs`，有两个入口：VPS 上的 `server/practice-server.mjs`，和 Cloudflare Worker（`wrangler.jsonc` + `worker/`，状态放在一个 Durable Object 里）。Cloudflare 后台连接本仓库后推送即部署；密钥 `PRACTICE_API_KEY` 在后台「设置 → 变量和机密」里添加。建议把构建监视路径限定为 `wrangler.jsonc`、`worker/*`、`server/*`、`site/assets/practice/core.js`，否则每次发布笔记都会重新部署后端、打断正在进行的出题。

资料分三类，自动判断、可手动改：PPT 一页一个出题单位；笔记按段落切，试卷按题号切（`site/assets/practice/cut.js`，跨栏、跨页的题会拼在一起）。有文字层的 PDF 在浏览器里切；扫描页经后端发给 PaddleOCR 官方接口（PaddleOCR-VL-1.8，`server/layout.mjs`）识别版面，令牌是密钥 `PADDLEOCR_ACCESS_TOKEN`；没配置、识别失败或超过上限时按空白行切，页面会写明是哪几页、什么原因。上限在 `site/assets/practice/scan.js`：每份 200 页，每个 IP 每小时 600 页；飞桨自己的上限是每天 20000 页。`/health` 的 `layoutSet` 表示令牌是否读到。

除 PDF 外还收 `.docx`、`.pptx`、`.md`、`.txt`，都在浏览器里读，原文件不上传：

- Word、md、txt 由 `site/assets/practice/office.js` 读成文字行（公式转 LaTeX，表格转 Markdown，自动编号补回来），用和 PDF 相同的规则切片段。片段以文字发给后端，Word 里的插图拼成一张图附上，和文字里的 `[图N]` 对应；WMF、EMF 和 Word 图表浏览器画不了，页面会提示有几处。
- PPTX 由 `site/assets/practice/pptx.js` 逐页画成图片，之后和 PDF 课件一样。渲染库是 `site/assets/vendor/pptx-renderer/`（@aiden0z/pptx-renderer 1.4.0，Apache-2.0）。升级时要重做这些改动：取 npm 包里的 `dist/aiden0z-pptx-renderer.browser.es.js`，把图表初始化的 `i.setOption(e)` 改成 `i.setOption({ ...e, animation: false })`（否则截图时柱子还没长出来）；给 `renderSlideToContainer` 传 `mediaUrlCache: this.mediaUrlCache`（各页共用图片地址）；给调亮度、对比度的函数（读 `bright`、`contrast` 的那个）按图片地址和参数加缓存（否则模板背景每页重算一遍，一页慢 0.2 秒左右）；图片要调色时，把等它 `load` 的 Promise 放进 `asyncTasks`（否则电脑忙时会截到没调过色的背景）；再用 esbuild 压缩。
- 老格式 `.doc`、`.ppt` 不支持，页面提示先另存。

本地试用：设好 `PRACTICE_API_KEY` 和 `PADDLEOCR_ACCESS_TOKEN` 后运行 `npm run practice:dev`，打开 http://localhost:4321/practice/ 。

开发环境：在 `dev` 分支改，推送后 Cloudflare 按 `wrangler.preview.jsonc` 部署一套独立的练习页，地址是 `https://dev-cool-hotdog-github-io.<子域>.workers.dev/practice/`，题库、用量和生产分开，每日上限 500 万 token，不做难度盲测。试好再合并到 `main`，生产才会更新。后台要做的一次性设置：Settings → Builds 里切换到 Worker Previews，Preview command 填 `npx wrangler preview --config wrangler.preview.jsonc`；Settings 里给 Previews Base 配 `PRACTICE_API_KEY`、`PADDLEOCR_ACCESS_TOKEN`、`BANK_TOKEN`；Domains 里打开 Worker URL 的 Preview。

切换线上页面：把 `site/assets/practice/config.json` 的 `apiBase` 改成 Worker 地址。`workers.dev` 在国内通常打不开，需要绑自己的域名。
