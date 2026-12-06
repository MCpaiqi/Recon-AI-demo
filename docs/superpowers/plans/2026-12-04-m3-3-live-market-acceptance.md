# Recon-AI M3.3 受控真实市场验收实施计划

> 执行给 Codex：如环境提供，可使用 `superpowers:subagent-driven-development` 或 `superpowers:executing-plans`；未提供时直接按本文实施，不以技能安装为前置条件。本文定义下一轮实施，本次规划没有执行真实 Provider 调用。

**Goal:** 交付默认不联网的小型验收工具，在用户明确授权后最多运行三个固定市场场景，并对实际产物完成零额度回读、页面核查及诚实的证据记录。

**Architecture:** 正式 `server.js` + 仓库外隔离数据目录 + 单运行持久收据。只添加验收脚本、离线测试和说明，不修改业务 Provider、解析器、报告 schema 或产品页面。

**Tech Stack:** 现有 JavaScript ESM、Node.js >=18、`node:test`、`dotenv`；浏览器沿用现有可用 Playwright/Chromium，不新增运行依赖。

**Spec:** [M3.3 设计](../specs/2026-12-04-m3-3-live-market-acceptance-design.md)。执行前同时阅读 [AGENTS.md](../../../AGENTS.md)、[M3.1 交接](../../recon-m3-1-handoff.md)和 [M3.2 交接](../../recon-m3-2-handoff.md)。

**Global Constraints:** 三次新研究合计最多搜索18、页面36、应用模型尝试6；不是金额硬上限。真实调用需明确用户授权。一次授权只对应一份 prepare 计划及其规范输出目录，不换目录补跑。原始数据、日志、配置、截图均不入 Git。自动提交推送任务分支，不合并主分支或部署。

**Review Focus:** prepare 零网络；发送前名额持久化；完整隔离；失败不退回名额；模型业务错误的保守停止；零额度缓存 miss 不能误报通过；live 产物不混入 fixture；人工确认不能由工具代签。

## 0. 基线、分支与工作区

- [ ] 已核对主分支基线为 `d4fa6dafb96ca7501bab8e770a9f9561327bd1b0`，包含 M3.2 的 `e12b68328ea5524f71958f882c73cf6dcf8edb2d`。开工 fetch 后核对实际图谱，不把历史 SHA 当作永远不变的远端。
- [ ] 使用 `codex/recon-m3-3`；若已有本设计/计划提交，从该分支当前 HEAD 继续，保留规划提交。记录真实起始 SHA。不要另从旧 main 覆盖任务分支。
- [ ] 按现有工作树条件隔离；记录原有修改，保护 `docx/`、复现包、运行数据和配置。M0 忽略事项已收尾，不执行旧的 `.gitignore` 还原，不重新批量搬运或复制文档。
- [ ] 确认现有入口和合同：`server.js`、`src/market-research/{service,report-model,json-report-repository}.js`、`src/providers/openai-json-provider.js`、`public/{market-research-controller,market-report-model}.js`。读取所需代码即可，不重审历次全部 ZIP。

## 1. 文件职责及命令合同

| 路径 | 本轮职责 |
| --- | --- |
| `scripts/market-live-acceptance.mjs`（新） | CLI、显式模式、持久收据、目录互斥、正式子进程生命周期、API 编排及退出状态 |
| `scripts/lib/market-live-contract.mjs`（新） | 固定场景、配置/额度校验、脱敏计划、响应核验、停止判定；尽量纯函数 |
| `scripts/lib/market-live-browser.mjs`（新） | 仅在显式 `--browser` 时动态加载 Chromium，对同一零额度服务的已保存 live ID 做只读核查 |
| `test/market-research/live-acceptance.test.mjs`（新） | 使用注入的假 API/子进程和临时目录，覆盖工具的真实行为边界，绝不调用真实 Provider |
| `package.json` | 新增 `acceptance:market-live` 和 `test:market-live-tool`；仅后者接入默认 `npm test` |
| `.gitignore` | 补充 `data/market-research/`，保留现有 `docx/` 及其他规则 |
| `README.md` | 预检、授权、三次上限、只读核验、阻断与收据说明 |
| `docs/recon-m3-3-acceptance.md`（新） | 最终脱敏验收记录；明确实际执行、阻断、未覆盖及后续动作 |

保持工具小而直接。不新增通用任务系统、跨机器授权服务、自动修复循环或持久生产队列。

CLI 合同（输出路径由实际执行环境决定，必须在仓库外）：

```text
npm run acceptance:market-live -- --prepare --output "<绝对输出目录>"
npm run acceptance:market-live -- --live --run-id "<prepare返回的ID>" --output "<同一目录>" --browser
npm run acceptance:market-live -- --verify-only --run-id "<同一ID>" --output "<同一目录>" --browser
```

无模式时采用 prepare；缺少输出路径、模式冲突或未知参数时给出帮助并退出，不能默认进入 live。`--live`/`--run-id` 是防误操作条件，不能替代真实的用户授权。只有执行 Codex 已确认本轮授权时才调用第二条。

建议导出少量可注入接口，CLI main 只在被直接运行时触发：

```text
createMarketAcceptancePlan({ env, repoRoot, outputDir, codeSha, acceptanceRunId }) -> Plan
validateMarketAttempt({ scenario, response, plan, previousReport }) -> Check
getMarketStopReason({ report, health, transportError }) -> reason | null
runMarketAcceptance({ mode, outputDir, runId, browser }, deps) -> Receipt
```

`deps` 只负责本机服务启动/停止、请求、文件持久化和浏览器执行等边界。测试可替换这些边界，但不能让 live 模式接受测试传输或 fixture 服务。导入脚本和纯函数时不加载配置、不启动进程、不发请求。

## 2. 先完成离线 prepare 和计划绑定

- [ ] prepare 只读取本地 Git、运行时、已有配置和文件路径；不 fetch Git、不 ping Provider、不启动服务。需要安装依赖时使用现有锁文件；不把安装活动混称 prepare 零网络验证。
- [ ] 从用户现有环境/实际 `.env` 加载配置到内存，沿用现有优先级。仅记录配置存在性、模型名、净化后的主机和有效额度；绝不序列化原始 env、密钥、带凭据 URL、请求头或 `.env`。
- [ ] 需要既有 SerpApi 和模型配置；配置缺失记 `blocked_config`。地址按现有 Provider 接受的 HTTP(S) 格式校验，禁止嵌入账号密码；不自动改网关/模型/套餐，不做联网“验证密钥”。
- [ ] 明确阻断 `RECON_EVIDENCE_FIXTURE=1`、测试启动器及 `NODE_OPTIONS` 中的 preload/loader 注入；不删除污染标志后继续伪装 live。正式 child 的入口必须是当前仓库 `server.js`。
- [ ] 校验6项市场额度变量：`MARKET_RESEARCH_MAX_SEARCH_CALLS`、`MARKET_RESEARCH_MAX_PAGE_REQUESTS`、`MARKET_RESEARCH_MAX_MODEL_REQUESTS`、`MARKET_RESEARCH_ACTIVE_TIMEOUT_MS`、`MARKET_RESEARCH_PAGE_CONCURRENCY`、`MARKET_RESEARCH_PER_HOST_CONCURRENCY`。有效值取现有合法值和设计上限的较小者；非法值阻断，不能让服务静默回默认。0 是有效的禁用值，不能写成空字符串；并发最低为1。
- [ ] 输出目录检查规范实际路径及符号链接，不允许仓库内目录或生产数据目录。首次 prepare 仅可创建专用目录；已有未知文件不能覆盖。为准备状态生成 `acceptance-plan.json` 和 `acceptance-receipt.json`，重复 prepare 只能读取既有一致计划，不能重置消耗。
- [ ] 工具先完成离线验证并提交，再生成用于授权的最终 prepare。`acceptanceRunId`、规范输出路径、仓库路径/代码SHA、三个固定输入、有效额度及必要的非秘密配置摘要写入计划。以同一 ID/path 调用 live；复制目录、改输入、改额度或改程序导致计划不一致时阻断，回到离线准备和授权核对。仅更新交接文档不算程序变化，也不能重置名额；收据保留实际执行代码的SHA。
- [ ] 执行 Codex 在交接中把授权对应的 ID/path 记清楚；不得另建目录或新 ID 重用原授权。工具只保证该运行的持久名额，不声称跨删除、跨机器的全局费用控制。

离线测试至少包括合法准备的正向对照，以及缺配置、非法额度、污染、仓库内/符号链接路径、含模拟秘密的日志、重复 prepare/复制路径。通过注入边界计数或本机拦截确认 prepare 不发网络、不启动服务，不能只断言代码里没有 fetch 字样。

## 3. 固定三次执行与持久额度

- [ ] 场景常量严格为同产品 `不锈钢厨房水槽`、同窗口 `当前公开资料`：VN 普通、SA 普通、VN 刷新。API 只发送现有4字段，不加入虚构的服务端 runId/idempotency 参数。
- [ ] acquire 输出目录互斥；同一目录只能有一个拥有本轮服务的工具。冲突和无法确认结束的旧进程应阻断，不能“清理全部 Node”。不扩展成跨进程生产队列。
- [ ] child 设置设计列出的全部6个数据路径，使用专属可用端口，API 只访问该 child 的 `127.0.0.1` 地址。当前服务并未承诺仅绑定回环网卡，不虚报为新增网络隔离功能。
- [ ] 启动失败在发送新研究前退出；只启动正式服务，不用 `withFixtureServer`、`market-provider-fixture` 等替换 DNS/Fetch 的工具。
- [ ] 每次 POST 之前先持久预留场景名额，记录 `reservedAt` 和输入；持久化失败则零 POST。预留成功后即计一次，即使请求未送达、断线或服务失败也不返还。使用原子替换收据，避免半截 JSON 被当作未执行。
- [ ] 按顺序 await 三次，绝不并行；客户端等待上限采用240000ms，覆盖180000ms主动期限及保存余量。该等待是单个请求的上限，不改变服务端采集额度。执行期间保持简短进度说明。
- [ ] 核对 `{ok, report, fromCache, requestUsage}`、四项非负整数用量、report ID/input/country/recipe/origin 和执行记录。初始专用目录的两次普通研究应 `fromCache=false`；刷新必须是新 ID，VN 前驱正确。保留 complete/partial/unavailable 原状态，不自行把它改为工具状态。
- [ ] 每次核对实际用量不超过该计划有效上限及总体上限；缺失或冲突记异常，未知消耗不能记0。实际远程模型成功须有成功执行记录，不能凭 health ready 或本地回退判定。
- [ ] 可观察的搜索/模型 Provider 鉴权或配额错误、存储/计量错误、未确认请求、持续 Provider 不可达应阻止后续新场景。每项 `model_business_error` 一律保守停止，不能被后一协议 ready 覆盖。将持续不可达落实为可复核条件，例如同一 Provider 本轮所有已发尝试均以连接/DNS/超时失败且无一次成功，并记录依据；不要从普通目标网页的403或打不开推断 Provider 鉴权失败。partial/unavailable 本身不自动等于 Provider 故障，也不触发追加采集。
- [ ] 请求 timeout/disconnect 后记 `unconfirmed`，只查本轮落盘；不重发 POST。若能找到精确匹配的已保存报告，可以补记确认来源，但名额不恢复。停止并确认旧 child 退出后才能重启读取；不能确认退出则以阻断收尾。
- [ ] 无论成功失败均保存收据并终止本轮拥有的 child。已发过 live 的计划禁止再次 live；不自动“从失败点恢复”发送剩余 POST，后续仅 verify-only。

关键离线测试：三次成功的顺序/计量正例；持久化失败时零 POST；第一次网络失败仍消耗名额且不重试；第二次鉴权失败后没有第三次；业务错误后备用协议成功仍停止；普通 partial 可以按计划继续；同目录二次 live 被拒绝；请求无法确认不虚报零用量。

## 4. 零额度回读、版本和文件不变性

- [ ] 采集 child 完全退出后，以相同目录/端口/origin/recipe 启动正式 server.js，覆盖 search/page/model 三项为字符串 `0`，其余设置不增加。verify-only 也强制此配置，不能读取后意外变成新实测。
- [ ] 读取已确认的全部报告 ID，比较 GET 与原响应及存档对象；保存并比较历史文件 SHA-256。VN 刷新为 unavailable 时它仍是最新版本，v1仍可按原 ID 阅读。
- [ ] 对已有确认报告的国家，各发一次完全相同输入且 `refresh=false` 的缓存核验 POST；严格要求 `fromCache=true`、该国最后确认 ID、`search/page/modelRequests/activeDurationMs` 均为0。报告自身的历史生成 budgetUsage 不能因此被清零。
- [ ] 零额度缓存 miss 可能创建 unavailable：记录失败和新文件，停止该项核验，不自动删除/修补快照，不把它当成旧报告的合法最新版本掩盖问题。它不消耗新 live 名额，但证明缓存验证失败。
- [ ] 再次停止并重启零额度服务，精确 GET 复核持久性。原已保存文件字节和原时间必须一致。未取得报告的场景标 not_run/unconfirmed，不能造报告来填满表格。
- [ ] 若有真正需要重新采集的缺陷，输出最小复现和独立后续任务；本轮工具不改生产报告、旧 run、共享索引、档案或批次数据。

离线正反例覆盖缓存命中但保留非零历史 budgetUsage、意外 miss、错误 ID、任一非零 requestUsage、旧文件变化、退出未确认时禁止启动第二个 child。用少量本机 HTTP 行为测试检验正式包装/持久路径即可，测试环境必须没有真实 Provider 密钥和网络通道；不复跑全部历史市场原包。

## 5. Chromium 读取同一批 live 产物

- [ ] 在 `--browser` 时动态加载现有 Playwright，沿用 `RECON_PLAYWRIGHT_MODULE`、`RECON_CHROMIUM_PATH` 配置方式；模块/可执行文件缺失明确记 not_run，不新增产品运行依赖，不让导入 CLI 自动安装浏览器。
- [ ] 只使用本工具已启动的零额度服务，读取收据中的精确 report ID。每个视口使用新 context，限制页面请求为该服务同源；不从 browser 打开源网站或额外发研究 POST。
- [ ] 使用现有 `marketReportSessionKey` 指针结构 `{schemaVersion:1,reportId}` 恢复，检查1440px与390px。实际打开市场页，核对产品、国家、版本、状态、逐值引文、数字口径、缺口和历史用量与同一 API 产物一致。
- [ ] 刷新应只有相应 GET，不触发 POST。VN 若有两版，检查精确旧版/新版回读。记录页面脚本错误、横向溢出及实际请求序列；截图保存在仓库外。
- [ ] 本轮 live 生成由 API 发起，浏览器只验回读。不能写成“页面生成按钮已完成 live 调用”。不要把现有 fixture 浏览器检查输出当成本轮真实结果。

本轮不更改产品 UI，因此不要求重跑全部发现、档案、批次浏览器套件。若实施确实越出文件表修改共享 UI，先说明必要性并补受影响回归；优先保持本轮范围。

## 6. 来源核查与结果分级

- [ ] 为每国最后确认版本建立审核表：fact/analysis ID、原值、evidence/quote ID、文档 URL、采集/原发布时间、国家/产品/统计口径、支持关系和待确认项。逐项覆盖关键摘要/分析及所有显示数字，不只抽查漂亮的一条。
- [ ] 依据保存的正文与归属记录核对独立来源；两篇转载同一原始报告不能当两组，同底层数字不能当独立交叉验证。未知不显示为0，样本/预测/进口/零售/企业意向不得混用。
- [ ] 仅在用户另有对应授权时，最多审阅4个已有来源的公开文档页面（每国最多两组）；不新增搜索或模型，不向报告补写审阅所得证据。独立记录审阅访问，与服务 requestUsage 分开；页面资源可产生多次 HTTP，不谎称4页等于4请求。
- [ ] 标出无数字、源站打不开、不支持格式、正文不足和有据可复现的归属错误。助手核查与用户人工确认分栏，后者未发生时填 pending。
- [ ] 分开给出工具/回读验证、真实搜索/抓页/远程模型、来源审核和正式演示资格。技术交付可以如实收尾为 partial/unavailable，正式双市场演示须两国各自 complete、有至少两组可核查独立相关正文、关键解释有据并获人工确认。
- [ ] 缺配置或缺授权时，完成工具和离线证据，明确 live 未运行；不得把准备交付写成 M3.3 真实验收全部通过。固定样本可测试工具状态，但不能成为业务验收材料。

## 7. 有限测试、交付和停止

- [ ] 实施过程中以新工具的行为测试为主；先复现关键失效再实现。新增测试必须能检验错误行为，不写仅镜像函数内部实现的断言。
- [ ] 完成后运行 `npm run test:market-live-tool`、`npm test`、变更脚本 `node --check`、`git diff --check`。默认回归不得包含真实验收或 `--live`。锁文件不变，不因脚本增加依赖。
- [ ] 在实际 Node18.0.0 至少运行新增工具定向测试与 prepare；如未运行 Node18全量则明确说明，不引用上一轮全量结果冒充本轮执行。记录当前 Node/浏览器实际版本及真实测试数，不预写“全部通过”。
- [ ] 用户已授权时按上述固定计划执行一轮，并以设计 A–H 矩阵逐项登记。未授权时停在可审查的准备结果，并列出授权所需的确定 ID/path/预算，不反复询问安装、提交或推送。
- [ ] 写入 `docs/recon-m3-3-acceptance.md`：起始SHA与变更文件、命令及实际退出码、实际场景/ID/版本/状态/次数、停止原因、原始产物的本地定位方式和哈希、来源核查表、人工 pending、未覆盖项及下一步建议。只挑白名单字段生成可提交摘要，人工检查链接和错误文字中没有凭据。
- [ ] 原始报告、响应正文、日志、截图、密钥、用户数据均留在仓库外。检查暂存 diff 和新增 `.gitignore` 实际匹配。保留开工前用户文件，按本轮路径暂存，不 `git add .`。
- [ ] 创建独立提交，推送 `codex/recon-m3-3`，用实际远端引用核对完整SHA。不要自动合并 main、部署、发邮件或进入M4。

收据建议至少包含 `schemaVersion`、`acceptanceRunId`、计划摘要、代码SHA、规范输出目录、场景预留/请求/确认状态、报告ID与计量、停止原因、只读核验、历史文件哈希、浏览器结果及来源审核索引。报告 resultStatus、工具执行状态和人工确认状态是不同字段。

进程退出0只代表该模式按约定收尾，不能等于全部业务通过。明确区分 prepared、collected/verified、stopped/blocked 与 invariant_failed；README说明对应退出码和读取收据方式。缺授权/配置及技术阻断须可见，不能只打印一个绿色成功。

## 8. 规划自审与执行边界

本计划已依据合并后的实际 API、缓存顺序、计量字段、子进程数据路径和浏览器恢复键编写。独立 builder 检查提出的两点已解决：授权以计划ID/规范路径绑定，跨运行复用由执行方禁止；历史模型业务错误采用保守停止，不依赖可能被覆盖的 health。

本轮不增加报告 recipe 版本，不修改 v1–v9 历史快照，不补修 C1 P3，不以多轮真实抓取调试解析。M2三家企业的人工核查、SA办公家具、M4开发信和部署保持独立。若真实数据揭示影响正确性的缺陷，用本轮已保存产物形成离线可复现任务；后续修复无需先消耗第二轮真实额度。
