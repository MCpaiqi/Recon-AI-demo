# Recon-AI M3.2 Market Brief Page Implementation Plan

> **For agentic workers:** Use `superpowers:subagent-driven-development` or `superpowers:executing-plans` when available. The steps are self-contained for local Codex without these skills; missing optional plugins must not block work.

**Goal:** 在现有市场调研页交付逐值来源、显式重新采集、精确版本回读与刷新恢复，并收尾 M0 遗留的 docx/ 忽略改动。

**Architecture:** 保留原生页面，拆出市场报告投影、请求状态和视图三个模块。M3.1 后端负责事实与不可变报告；浏览器管理本次报告、查看版本及请求归属。app.js 接线并局部更新，一个 session 指针用于恢复。

**Tech Stack:** 现有 JavaScript ESM、HTML/CSS、Node.js >=18、Node 测试和 Playwright/Chromium；不新增运行依赖。

**Spec:** [M3.2 设计与固定验收矩阵](../specs/2026-12-04-m3-2-market-brief-page-design.md)。先读两份文件。本计划补全原分支 57 行初稿的状态、错误、用量与收尾边界。

## Global Constraints

- 使用原生 HTML/CSS/JavaScript ESM 和现有 Node.js >=18 基线，不引入前端框架或新运行依赖。
- 只接入已有市场报告合同；不修改 M3.1 的事实抽取、数字口径、来源归组、配方、缓存系列或历史报告文件。
- 新市场页面只调用 `POST /api/market-research` 与 `GET /api/market-research/:reportId`；保留旧 `/api/research` 及服务端使用的 `public/research-report.js` 兼容行为。
- 后端 `resultStatus`、事实状态、来源归属、数字和原始时间保持原值；未知值保持未知，不在浏览器生成机会分、价格带、市场规模或商业结论。
- 固定样本和回环 HTTP 是本次验收范围；真实 Provider、人工业务核查、合并 main、部署及后续里程碑不在本次实施范围。
- 本地验证通过后按根目录 `AGENTS.md` 自动提交并推送同名任务分支，核对实际远端引用；不强推或改写共享历史。

## Review Focus

1. B 已提交而 A 的 POST/恢复/错误迟到：不覆盖 B 的报告、指针、草稿、忙碌状态。任务 2、3 验证。
2. unavailable 新快照与网络失败：前者采用新报告，后者保留旧版，用量不能冒充零。任务 2、3 验证。
3. 连续回看历史及读取失败：previous 取 viewed 前驱，return 取 current，重试只 GET，历史不改恢复指针。任务 2、3 验证。
4. 数字另有样本/预测限定引文：全部 quote、量级、统计期、冲突读数和 code-only 原因可见。任务 1、3 验证。
5. 市场回调晚到时用户正在另一页审核：原 DOM、草稿、选区、焦点和既有指针不受影响。任务 3 Chromium 验证。

---

## 文件职责

| 文件 | 操作与职责 |
| --- | --- |
| `.gitignore` | docx/ 已于 10dbd60 纳入 Git；任务 0 清理原工作区的同一旧差异 |
| `public/market-report-model.js` | 新增纯投影、结构/引用对应、安全链接；无 DOM/fetch/storage |
| `public/market-research-controller.js` | 新增唯一市场请求入口、意图序号、current/viewed、session、精确 GET 重试 |
| `public/market-report-view.js` | 新增局部渲染；不发请求、不从表单取报告身份 |
| `public/index.html`、`public/app.js`、`public/styles.css` | 修改市场表单、事件、恢复及局部样式 |
| `test/frontend/market-report-model.test.mjs`、`test/frontend/market-research-controller.test.mjs` | 新增投影/状态行为测试，加入 npm test |
| `test/frontend/market-report-browser-check.mjs` | 新增实际市场 API/Chromium 验收；隔离夹具沿用测试设施 |
| `package.json` | 新增 test:market-report-ui、test:market-report-browser，前者加入默认回归 |
| `README.md`、`docs/recon-m3-2-handoff.md` | 操作、A–H 结果、提交/推送、本地忽略收尾 |

按 0→1→2→3 执行。投影接口稳定后再写控制器及页面；合同/测试复核可并行，避免多人同时改 app.js。不规定测试总数。

### Task 0: 收尾 M0 忽略规则并建立本地基线

**Files:** 任务分支 `.gitignore`、原工作区 `.gitignore`、Git 实际本地 `info/exclude`；保护原 docx/ 文件及 ZIP。

**Interfaces:** 输入为已提交的 `10dbd60ce8150bed813e09f3e7c8cec8223a6dfe` 和实际本地状态；输出为可实施的现有 M3.2 工作树、仍被忽略的原文件及核实的本地清理结果。

- [ ] **核对基线。** 读适用 AGENTS.md、设计、计划、M3.1 交接。记录 status、暂存差异、HEAD、`git worktree list --porcelain` 与实际 origin。fetch 后确认 codex/recon-m3-2 包含忽略提交及最新计划，不从旧 main/M0 重建同名分支。
- [ ] **备份与核对。** 在实际原工作区检查 `git diff -- .gitignore` 及暂存区，确认是否只有历史 docx/ 新增行；在仓库外备份该文件，记录原任务文档/ZIP 清单与 SHA-256。原文档及备份不入提交。
- [ ] **让旧分支继续忽略 docx。** 原工作区执行 `git rev-parse --git-path info/exclude`，保留该文件原内容，幂等追加 `/docx/`。对真实文件执行 `git check-ignore -v -- <docx/实际文件>`。本地排除不入 Git；任务分支 .gitignore 是共享规则。
- [ ] **清理已归档的唯一差异。** 仅在备份/哈希、远端提交、本地排除均确认，且暂存区没有该文件用户改动、工作区仅有已归档 docx/ 行时，在原工作区执行 `git restore --source=HEAD --worktree -- .gitignore`。用户本轮明确授权这项单文件收尾。混有其他规则时只消除已归档对应差异，保留其余，不整文件覆盖。
- [ ] **复核原文件。** 历史未暂存差异消失，docx/ 文件和 ZIP 存在且哈希不变，check-ignore 有效，其他改动保留。不能访问原工作区就明确未执行，不能宣称 Windows 本地已清理。
- [ ] **进入现有任务工作树。** 已有工作树使用该分支就复用，否则从核对后的远端创建；仅在干净且可快进时快进。不使用 -B、hard reset、clean 或强推。按锁文件安装并运行基线 npm test，记录 Node、基线 SHA 与结果，供缺陷归因。

没有新仓库差异就不造空提交，不要求另行合并旧 M0 分支。正式规则随 M3.2 正常审查合并进入 main。

### Task 1: 报告投影与引用

**Files:** 新建 `public/market-report-model.js`、`test/frontend/market-report-model.test.mjs`。

**Interfaces:** `projectMarketReport(report) -> MarketReportView`、`safeMarketSourceUrl(value) -> string|null`。纯投影不修改输入；报告级必需结构异常抛 `code='INVALID_MARKET_REPORT_RESPONSE'`。可选缺失/单条悬空引用按设计显示。

MarketReportView 字段为 `identity:{id,version,previousReportId,inputHash,recipeVersion,evidenceOrigin,generatedAt}`、`input`、`resultStatus`、`summary`、`facts`、`analysis`、`uncertainties`、`nextSteps`、`reasons`、`coverage`、`sourceDocuments`、`evidenceRecords`、`budgetUsage`、`modelMode`、`collectionState`、`executions:{queries,pages,models}`。事实引用投影为 `{evidenceId,quote,evidence,referenceStatus}`，最后一项为 resolved/missing；原 fact.status 保留作诊断，悬空引用不渲染成正常支持标签。

- [ ] **写行为反例。** 基于既有 fixture 的隔离报告新增 `preserves_all_fact_quotes_and_numeric_scope`、`shows_code_only_reasons_and_unknown_values`、`uses_server_coverage_without_regrouping`、`reads_legacy_optional_fields_without_mutation`、`flags_missing_reference_and_blocks_unsafe_href`。断言全部冲突读数/限定引文、0 与 null、量级、国家/窗口/统计期、纯定性内容、输入对象前后不变。
- [ ] **确认先失败。** `node --test test/frontend/market-report-model.test.mjs` 应因缺失行为失败，不使用真实 Provider 或用户数据。
- [ ] **实现投影。** 按设计第 6 节白名单投影，按 ID 连接全部证据/来源，不按 URL 折叠；code-only 原因可见；历史配方不重算。链接仅无凭据绝对 HTTP(S)，正文由视图安全渲染。
- [ ] **验证。** 重跑命令全部通过；读 diff 确认未引入后端模块、正文解析、评分或换算。
- [ ] **提交阶段。** 按两个实际路径暂存检查，提交 `feat: project market reports with cited facts`。阶段独立成立才提交，不为凑提交数提前交付；任务完成后按 AGENTS 推送核实。

### Task 2: 请求归属、版本与恢复

**Files:** 新建 `public/market-research-controller.js`、`test/frontend/market-research-controller.test.mjs`，消费任务 1。

**Interfaces:** `createMarketResearchController({request,storage,onChange})`；request 与现有 requestJSON 同签名：`request(url,method='GET',payload)`；storage 是可能抛错的 `() => window.sessionStorage`；onChange 接收只读快照。

暴露 `submit(input)`、`isDuplicate(input)`、`refresh()`、`restore()`、`readPrevious()`、`returnToCurrent()`、`retryRead()`、`snapshot()`。异步失败通过快照呈现，避免未处理 rejection。snapshot 至少包含 currentReport、viewedReport、attempt、storageNotice 和按钮可用状态；report 为任务 1 的视图，ID/版本字段从其 identity 读取，例如 currentReport.identity.id。attempt 含 `kind,method,targetReportId,input,sequence,status,error,fromCache,requestUsage,reportId`。控制器决定响应采用资格。

- [ ] **写固定关系测试。** 请求替身记录方法/路径/payload，用显式延迟 Promise 控制顺序，不依赖随机网络时间。

  | 测试 | 必须断言 |
  | --- | --- |
  | latest_intent_owns_report_pointer_and_busy_state | 同输入一次 POST；B 取代 A；A 成功/失败/finally 和旧恢复 404 都不覆盖 B |
  | unavailable_snapshot_differs_from_transport_failure | 200 unavailable 采用新 ID；HTTP/JSON/网络失败保留旧版；用量未知；429 保留 Retry-After |
  | history_uses_viewed_previous_and_keeps_current | v3→v2→v1→返回 v3 全为精确 GET；current/session 一直 v3；POST 收据不套到历史 |
  | restore_is_read_only_and_clears_only_owned_pointer | 恢复一次；暂时失败保留；有效 404 仅清自己；迟到 404 不动新指针；重试 GET 原目标 |
  | draft_storage_and_response_identity_remain_separate | 草稿不改刷新参数；存储抛错仍可本页操作；GET 的 ID/系列错配不采用；空窗口省略，未知国家保留；旧配方报告刷新可合法返回当前配方新系列，前驱不跨系列拼接 |

- [ ] **确认先失败。** `node --test test/frontend/market-research-controller.test.mjs`，记录缺失行为。
- [ ] **实现控制器。** 落实设计第 5 节，GET 目标 ID 安全编码；不增列表、跨标签 registry、自动采集或后台队列。现请求助手无 AbortSignal 时用意图序号即可，不为此改写共享网络层。
- [ ] **验证。** `node --test test/frontend/market-report-model.test.mjs test/frontend/market-research-controller.test.mjs` 全通过，只读请求轨迹无 POST。
- [ ] **提交阶段。** 按实际文件提交 `feat: control market report requests and version reads`；测试不写用户 data 目录。

### Task 3: 页面闭环、浏览器验收与交付

**Files:** 新建 `public/market-report-view.js`、`test/frontend/market-report-browser-check.mjs`、`docs/recon-m3-2-handoff.md`；修改 index.html/app.js/styles.css 的市场区、package.json、README.md；必要时增补隔离测试夹具。

**Interfaces:** `renderMarketReport(container,snapshot)` 消费任务 2 快照，局部呈现正文、版本动作与请求提示；不读表单、不发请求。按钮用 data-market-action，app 分派控制器方法。表单 DOM 独立保留，草稿差异提示不参与报告身份判断。

- [ ] **先建页面反例。** 新脚本写 `official_market_api_and_citations`、`cache_refresh_history_and_restore`、`latest_query_and_late_restore`、`late_market_result_preserves_discovery_review`。记录市场请求轨迹、fixture Provider 实际计数和页面错误；旧页面应因走旧接口失败。正常闭环经过实际回环市场服务，延迟/429/404/网络失败允许受控拦截，不用整页 mock 报告代替全部验收。
- [ ] **接入原页面。** topic/market 改为 product/country，窗口可选，修正示例和聚焦；移除浏览器旧 runResearch/renderResearch/researchLoading 接线，旧 research-report.js 留给服务端。首次进入市场视图幂等 restore；提交/按钮调用控制器，示例只填表。在途同输入禁重复提交，但保留表单编辑和明确提交不同输入的能力，不禁用整个表单。
- [ ] **完成局部渲染。** 按设计显示全部口径/引用/诊断，业务状态与请求错误分开。加载/网络失败不清旧报告；换报告/版本时才重建正文，输入变化不重建表单/报告。回调不切导航、不动审核区、不抢焦点，样式限定市场区。
- [ ] **接入命令。** test:market-report-ui 执行两组 Node 测试并加入 npm test；test:market-report-browser 执行新脚本。沿用 RECON_PLAYWRIGHT_MODULE、RECON_CHROMIUM_PATH 和回环 fixture，不新增运行依赖。
- [ ] **执行 B–G 实际闭环。** VN/SA、三种状态、事实/引用/口径、缓存、刷新、unavailable 新版、前驱/返回、只读重试、恢复均有页面/请求证据。磁盘快照与同源重启 GET 一致，旧版对象/时间不变。三代链由控制器覆盖，浏览器选有意义的代表路径，不做全排列。
- [ ] **实际 Chromium 验收 H。** 市场 1440px/390px 覆盖正常闭环、长文本、键盘及错误；1560px 验证市场请求期间切到发现页编辑审核备注，晚到市场结果不改 textarea DOM/值/选区/焦点，不额外 PATCH。运行全部现有 `npm run test:discovery-browser`、`npm run test:company-dossier-browser`、`npm run test:company-research-batch-browser`。记录版本/退出状态，不以 Node VM 替代。
- [ ] **默认及兼容回归。** 按锁文件安装后完整 npm test，改动脚本 node --check 和 git diff --check。实际 Node.js 18.0.0 执行当前默认 Node 入口；npm 自身不兼容则依 package.json 顺序直接执行全部 Node 脚本并核对清单，不把定向说成全量。运行时不可得如实标注未测/阻断，不为凑数增加重复测试。
- [ ] **写交接。** README 说明实际操作；交接按 A–H 记录结果/失败、Node/浏览器版本、fixture/真实边界、M0 单文件收尾、原文件保护、变更清单和 C1 P3。未执行项目明确标注，不声称生产已验收。
- [ ] **提交、推送、核实后停止。** 按实际路径暂存，检查全部提交范围及 git diff --cached --check，提交完整改动，推送 `HEAD:refs/heads/codex/recon-m3-2`。用 git rev-parse HEAD 和 `git ls-remote --heads origin refs/heads/codex/recon-m3-2` 核对完整 SHA。报告任务与原工作区状态，停在 M3.2 等待审查。

## 结束条件

A–H 与约定检查有实证后结束。合同内缺陷继续修复；新后端解析、真实数据判断或新产品能力记录最小复现及是否真正阻断本合同，避免把页面任务扩为通用文本理解项目。

规划与忽略提交不代表 M3.2 功能已实现。云端无法操作 Windows 原工作区；本地完成任务 0 后才能报告历史未暂存改动已经消失。
