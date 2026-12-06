# Recon-AI M3.1 有来源的市场简报后端交接

## 基线与交付

2026-12-03 执行 `git fetch origin main`，并用 `git ls-remote --heads origin refs/heads/main` 核对。实际起点为 `ceac69865b09b0619198853b551625c4a0a7d62a`。它包含已审 M2.3 提交 `f8ff26c486db0b7c0b146fe07bb4f2b5ccf2a00a`，二者文件差异为空。`codex/recon-m3-1` 从此起点在独立 Git 工作树创建。[GitHub 差异](https://github.com/MCpaiqi/Recon-AI/compare/ceac69865b09b0619198853b551625c4a0a7d62a...codex/recon-m3-1)

| 文件 | 职责 |
| --- | --- |
| `src/market-research/service.js` | 输入与国家解析、配置上限、scope 内缓存复查、期限、保存前用量与取消处理 |
| `src/market-research/acquisition.js`、`observations.js` | 市场查询、URL 去重、逐命中记录、安全正文片段、来源归属与数字口径识别 |
| `src/market-research/synthesis.js`、`report-model.js` | 有引文的事实、同口径冲突、严格模型候选、保守本地整理、覆盖和读写校验 |
| `src/market-research/json-report-repository.js` | 单进程同 scope 串行、来源命名空间、不可覆盖原子发布、前序链核对 |
| `src/http/market-research-routes.js`、`server.js` | 两条独立 HTTP 路由、市场限流、断线取消、通用错误包装 |
| `src/lead-discovery/acquisition/`、`src/providers/openai-json-provider.js` | 在共享取证代码增补可选实际传输记账，早期调用仍使用原约定 |
| `test/market-research/`、`test/runtime/market-*.mjs`、`test/runtime/fixture-server.mjs`、`package.json` | 固定样本、回环上游、子进程服务器和默认测试入口 |
| `README.md`、本文 | API、运维边界、实测记录和后续验收模板 |

`public/`、旧 `POST /api/research`、根 `AGENTS.md` 和锁文件均无任务差异。新报告不经过旧页面的报告白名单，也不读取或写入发现运行、企业索引、档案或批次目录。

## 接口与版本

| HTTP | 输入与响应 |
| --- | --- |
| `POST /api/market-research` | `{product,country,horizon?,refresh?}`。200 `{ok:true,report,fromCache,requestUsage}` |
| `GET /api/market-research/:reportId` | 200 `{ok:true,report}`。按不可变 ID 回读，核对该版本较早的前序链 |
| 错误响应 | 400 无效业务输入或 ID，404 ID 在当前命名空间不存在，413 请求体超限，429 超过新研究限流，500 保存或回读失败。所有路由响应均带 `Cache-Control: no-store` |

示例输入。示例使用本机受控样本时才会得到下方固定值。

```json
{"product":"不锈钢厨房水槽","country":"VN","horizon":"未来 90 天","refresh":false}
```

注册表负责解析国家别名。输入保留原始大小写、规格与国家原词，哈希仅保守规范化空白。`inputHash` 同时包含产品、已注册国家的代码或未知国家原词、关注窗口、`recipeVersion` 和 `evidenceOrigin`。调整配方版本会开启新系列，版本从 1 计。原配方历史应继续按既有格式验证。

默认存储位置是 `data/market-research/reports/<origin>/<inputHash>/<reportId>.json`。通过 `MARKET_RESEARCH_DATA_DIR` 指定根目录，`fixture` 和 `live` 分命名空间。无 TTL，普通请求复用最新已存状态。显式刷新只采用当次证据，旧版本和历史 `budgetUsage` 原样保留。临时文件完成写入后通过不可覆盖的文件链接发布。作用域锁覆盖缓存复查、研究和发布，并在同进程的仓库实例间共享。

## 取证、约束与用量

| 环境变量 | 上限或默认值 |
| --- | --- |
| `MARKET_RESEARCH_MAX_SEARCH_CALLS` | 6 次实际搜索 |
| `MARKET_RESEARCH_MAX_PAGE_REQUESTS` | 12 次实际页面传输，包含重定向 |
| `MARKET_RESEARCH_ACTIVE_TIMEOUT_MS` | 180000 毫秒，共用期限覆盖搜索、网页和模型 |
| `MARKET_RESEARCH_PAGE_CONCURRENCY`、`MARKET_RESEARCH_PER_HOST_CONCURRENCY` | 同时 3 页，同主机 1 页 |
| `MARKET_RESEARCH_MAX_MODEL_REQUESTS` | 1 次逻辑综合，最多 2 次模型 HTTP 传输 |
| `MARKET_RESEARCH_RATE_LIMIT` | 每客户端每 60 秒最多新建 10 份报告，可收紧。缓存或 GET 无新增消耗 |

搜索、页面、模型次数及主动时间允许配置为 0。并发至少为 1。报告会记录非法预算设置或高于初始上限的收紧诊断。`requestUsage` 仅记录本次 POST 的 `search/page/modelRequests/activeDurationMs`。`budgetUsage.wallDurationMs` 延伸到本地收尾、准备保存时。具体费用保持 `null`。遇 DNS 失败或 0 页额度未启动页面传输时，页面使用量为 0。

先按计划搜索，最多 6 条查询、每条最多记录 5 个命中。保留每次命中的时间、摘要和对应查询。选入有限计划的文档有失败、跳过或被截去的处理正文时，覆盖记录会描述缺口。页内脚本和样式不会作为证据。采集仅支持安全抓取可读 HTML、XHTML 和纯文本，单页分析清理后最多 20000 字符、8 个证据片段。PDF、表格、付费墙内容和依赖 JS 渲染的正文需要另行取得。模型输入裁减至 60 条证据和 50000 字符内，按完整记录处理。

数字解析采用保守句式。可使用的定量陈述来自本轮成功抓取正文中的明确原句，保留数值原写法、倍率、单位、币种、国家、产品或 HS、期间、观察或预测、汇总或样本范围。明示口径不足或格式无法安全解析时保留原文线索。比较同口径冲突时可判断十进制倍率的等值关系，两条原始读数各自保留。来源自己标注的地域和样本边界保留，用户关注窗口不用于重写统计期。自动判定局限在可定位引文和已支持的句式，真实市场解释仍需人工核查。

来源组会归并同站、相同发布者、带原始链接或署名的转载，以及重复正文或引文。无可用观察时为 `unavailable`；有观察但独立正文少于两个或存在实质采集缺口时为 `partial`。固定样本验证两个独立相关正文和无缺口定性报告可为 `complete`。模型只可从本次交给它的有引文观察中组织简报，可选有限的分析类型。任一无据引文、数字、口径或分析字段使整份候选失效。额度允许时可走备用协议，最终由服务器使用本地证据回退。

## 本机 HTTP 固定样本

以下为 Node.js 24.14.0 最终全量回归中本机 HTTP 验收的一次记录。HTTP 服务器和搜索、网页、模型的上游替身均在回环地址。样本组织和数值专用于测试。

| 请求 | 实测摘录 |
| --- | --- |
| VN 首次 POST | 200，`fixture`，v1 `f96bf3de-46f0-49fc-8a8f-109a437cb353`，`complete/openai`。搜索/页面/模型实耗为 6/3/2，主动耗时 60ms。三页请求包含一次跳转，两个模型请求为 Responses 503 与 Chat 成功。 |
| VN 事实 | 引文 `In 2024, Vietnam imports of stainless steel kitchen sinks totaled USD 1.2 million.`。`value=1.2`，`scale=1000000`，`currency=USD`，`period=2024`，`observed/reported_aggregate`。 |
| VN 缓存、文件、GET、重启后 GET | 原始快照与文件及回读相等，本次请求用量四项为 0，上游 trace 不增。 |
| VN 失败刷新 | v2 `11361d62-eccb-4f6a-9dff-81dad27af844`，`unavailable`，`previousReportId` 指向 v1。本次实耗 6/0/0，主动耗时 20ms。之后普通 POST 回读 v2，v1 原文件与 GET 继续保留。 |
| VN 与 SA 并行 | 两市场记录彼此独立。VN 的 USD 和两次模型传输、SA 的 SAR 和一次模型传输分别保留，同输入并发只采集一次。 |
| 断线、异常及原文件 | 断线时停止正在处理的模型传输并安全保存已收集的正文事实，未启动备用协议。目录写失败或已存报告损坏返回 500。测试中的原 run、索引、档案和批次文件字节一致。 |

## 验证和受保护文件

| 检查 | 结果 |
| --- | --- |
| `npm ci --offline --no-audit --no-fund` | 在隔离工作树依锁文件安装，基线和最终回归前均退出 0。 |
| 基线 `npm test` | Node.js 24.14.0 / npm 11.9.0，421 项通过。 |
| 最终 `npm test` | Node.js 24.14.0，457 项通过，失败 0，退出 0。包含 `npm run test:market-research` 的 30 项和真实本机 HTTP 的 6 项。 |
| Node.js 18.0.0 | 全部 60 个脚本入口退出 0，TAP 汇总 455 项通过、失败 0。逐条读取 `package.json` 中 `npm test` 所列脚本的 `node` 命令，使用实际 `node.exe v18.0.0` 依序执行。 |
| `npm run test:discovery-browser` | 真 Chromium 156.0.8078.4、Playwright Core 1.64.1，13 组场景，退出 0。 |
| `npm run test:company-dossier-browser` | 同一浏览器，390/1440/1560px、跨标签及指定版本回读与 404 回退，退出 0。 |
| `npm run test:company-research-batch-browser` | 同一浏览器，5 组场景，退出 0。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 所有本轮变更 JS/MJS 以及工作区和暂存差异检查通过。 |

模型及报告负例保留正确证据 ID，只修改数值、币种、指标、年份、国家或引文。覆盖样本和预测、过去统计期、超范围资料、相同发布者跨站和同源短中文正文、原地址转载、计划查询失败或页面预算跳过。还检查业务错误 HTTP 200、重定向逐跳、协议回退、截止、取消、零预算、实际原子链接碰撞、错误版本链和缓存的存档原样性。

开工、收尾均对原 `.gitignore` 与 `docx/` 实际文件做 SHA-256 比对。41 个路径及哈希完全一致，其中有 6 个 ZIP。原工作区仍在 `codex/recon-m0`、HEAD `e086bc431dad85b33e8c61062229384d4289fdd6`，原 `.gitignore` 仍未暂存，原暂存区保持空白。提交后对照 `git rev-parse HEAD` 和 `git ls-remote --heads origin refs/heads/codex/recon-m3-1` 复核任务分支。

## 后续正式验收

M3.2 页面接线、真实 Provider、人工市场核查和部署属于后续工作。M2 留下的三家真实企业人工核查也仍待执行。正式调用需要单独授权，并记录实际搜索词、页面以及三类耗用。

| 场景 | 人工复核项目 |
| --- | --- |
| 不锈钢厨房水槽 → VN | 核查至少两个独立原始来源，逐条检查地理、产品/HS、统计期、单位、币种、样本范围、预测与观察。 |
| 办公家具 → SA | 核查同一份报告的独立归属和关键解释，记录无法读取的 PDF、付费或 JS 页面以及缺失口径。 |
| 缺少定量资料 | 评估定性报告能否支持具体核查方向，记录 `partial/unavailable` 的依据。 |

本轮交付停在 M3.1，等待审查。

## R1–R3 审查补修

2026-12-03 在 `codex/recon-m3-1` 上核对本地 HEAD 和实际远端引用均为审查基线 `11571b3262a7e70f0c9be375b76ece955eeb93be`，从该提交续作。先在 Node.js 24.14.0 上按锁文件离线安装，再将未经改动的原包解压到临时目录运行。核心 18 项实测 8 通过、10 失败，退出 1，其中证据流程 7/14、回环 HTTP 1/4。C1 单独实测 1/3，退出 1。[GitHub 补修差异](https://github.com/MCpaiqi/Recon-AI/compare/11571b3262a7e70f0c9be375b76ece955eeb93be...codex/recon-m3-1)

| 审查项 | 根因与修复 | 固定样本对照 |
| --- | --- | --- |
| R1 数字限定 | 原提取按块拆开后丢失作用范围，假设、否定、样本标题和预测上下文可进入实际汇总。新证据上下文记录原始摘录所在块和章节。明确假设、否定或与预测限定矛盾的读数留在原文证据中。可明确绑定的样本及预测保留对应范围与附加引文。模型输入、本地回退与版本回读使用同一套限定判定。 | 无限定的 SAR 2.4 million 仍为 `reported_aggregate`。带引用的样本保持 `sample`，明确预测保持 `forecast`，相邻否定及后置全篇假设不会产生 supported 数字。独立正常章节和渠道观察可继续采用。 |
| R2 转载归属 | 原 HTML 清理只留下链接显示名称。现在按最终抓取 URL 解析归属声明中的安全 href，保存在关联证据的 `evidenceContext.links` 与文档的 `originalSourceUrl`。以原始 URL 判断归属，显示标题仍保存在 `originalSource`。 | 同 href 的两篇回环转载归为一组，保留两条观察。可见原始 URL 的既有对照继续通过。相对 href 按各自最终地址解析，两个实际目标不同的对照仍为 `complete`。没有可核实的原始链接时保留独立性未知，也不会为了解析归属额外抓取。 |
| R3 国家别名 | 原比较键使用原始地区文字，导致已识别的同一目标国家分组。现在使用已经确认的国家代码参与比较，原始地区、引文、读数和其他口径维度继续分别保存。 | `United States` 2.4 与 `USA` 3.6 同为 `conflicting`，报告返回 `partial` 和 `MARKET_NUMERIC_CONFLICT`。读数相同、币种不同或期间不同的对照保持可区分。 |
| C1 无效模型配置 | 仅在使用计量 hook 的请求中，先校验 URL、Headers 并序列化请求体，再预留传输次数。原无 hook 调用经过既有回归。真正启动的网络请求继续记账。 | 正常回环地址上游实收 1 次，报告记 1 次。无协议地址和不合法授权头各实收 0 次、报告记 0 次，返回 `local` 和 `MARKET_MODEL_CONFIGURATION_INVALID`。 |

修正后新生成的快照使用 `market-report-v2`，因此开始独立的 `inputHash` 缓存系列，首次研究从版本 1 开始。原 `market-report-v1` 继续用原配方语义回读和校验，文件、来源 ID、生成时间与历史用量不迁移。HTTP 回归从审查基线实际保存的 R3 快照回读旧版，在同输入上创建新版，再重启回读两份文件；旧快照字节一致，新版缓存回读零新增调用。

### 补修后的回环 HTTP 摘录

四个用例均经过 `POST → 磁盘 JSON → GET → 普通 POST 缓存 → 服务重启 GET`。每份新研究的上游实测为搜索/页面/模型 `6/2/0`，缓存和 GET 无新增传输。

| 用例 | 状态与持久结果 |
| --- | --- |
| 正常数字对照 | `b74ef37a-6fc7-4eee-802b-23a4b194bc49`，`complete`。两独立正文，SAR 2.4 million/2024 保留。 |
| R1 | `3eac7fb3-2d34-4b5b-b8ff-3abccb63a5da`，`partial`。假设限定和原数字并存于证据，数字不进入事实，独立渠道观察保留。 |
| R2 | `6c0db26a-56fb-47b0-93a2-1e980d6fa30d`，`partial`。两篇转载保留不同标题与观察，实际原始链接一致，独立组为 1。 |
| R3 | `4b6bec1a-a440-40aa-aef0-98b54345d2ca`，`partial`。原始地区字段为 `United States` 和 `USA`，2.4 和 3.6 两条读数均保留并标记冲突。 |

### 命令与结果

| 实际检查 | 结果 |
| --- | --- |
| `npm ci --offline --no-audit --no-fund` | 基线依锁文件安装，退出 0。 |
| `node "$reviewDir/run-review.mjs" "$repo"` | 原包未改。基线 8/18，补修后 18/18，退出 0。 |
| `node "$reviewDir/optional-model-config-regression.mjs" "$repo"` | 基线 1/3，补修后 3/3，退出 0。 |
| `npm test` | Node.js 24.14.0 / npm 11.9.0，481 项通过、失败 0。默认回归新增 19 项证据用例、4 项回环 HTTP 以及 1 项 C1 计量测试。 |
| Node.js 18.0.0 | 用实际 `node.exe v18.0.0` 依序执行默认回归列出的 62 个脚本入口，全部退出 0，TAP 汇总 479 通过、失败 0。 |
| `npm run test:discovery-browser`、`npm run test:company-dossier-browser`、`npm run test:company-research-batch-browser` | 真 Chromium 156.0.8078.4 / Playwright Core 1.64.1，三组命令均退出 0。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 本轮脚本语法和工作区、暂存区的差异检查通过。 |

本轮开工和收尾对原 `.gitignore` 与 `docx/` 共 44 个路径重新计算 SHA-256，其中包含 7 个 ZIP。路径及字节完全一致。原工作区仍在 `codex/recon-m0`，其 `.gitignore` 未暂存，原暂存区为空。补修独立提交到 `codex/recon-m3-1`，以 `git rev-parse HEAD` 和 `git ls-remote --heads origin refs/heads/codex/recon-m3-1` 核对远端。

本轮验收使用隔离固定样本及本机 HTTP。M3.2、真实 Provider、人工业务验收及部署仍待后续。当前停在 M3.1 等待复审。

## R1/R2 关联范围复审补修

2026-12-03 开工时，本地和 GitHub 的 `codex/recon-m3-1` 均为 `5e775ca37d3d11425ce67311fb556336891aab6d`。按锁文件离线安装后，将新复现包解压至临时目录原样运行。35 项实测 25 通过、10 失败，退出 1。限定语 9/13、来源与数字 15/17、回环 HTTP 1/5。旧核心 18/18、原 C1 3/3 均通过。[GitHub 复审补修差异](https://github.com/MCpaiqi/Recon-AI/compare/5e775ca37d3d11425ce67311fb556336891aab6d...codex/recon-m3-1)

| 缺陷 | 根因与修复 | 正向对照 |
| --- | --- | --- |
| R1-A 闭合章节 | 原相邻规则要求 scope 长度相同，跨 `</section>` 丢弃了明确指代。现在只沿可直接相邻的前一句或前一块末句定位，允许从已闭合的子章节回到父章节。 | 同章节否定继续生效。独立标题和中间独立内容阻止无依据回溯。否定、数字及原始抓取时间仍可追溯。 |
| R1-B 同段限定 | 原相邻规则会把前一块的数字也关联到同段末尾的限定。现在先定位同段内直接相邻的对象。连续直接引用可以指向同一读数，章节和全文限定另行处理。 | 2024 的读数被否定时，2023 的 3.6 原值、总体口径和引文保留。样本和预测变体只约束对应读数。三种模型模式使用同样的证据归属。 |
| R2-A 标签换行 | 原 `br` 将标签与锚点拆散。现在来源标签后的同段换行保留其直接值，保存显示文字和实际安全 href。无法取得目标的明确来源声明仍按转载处理。 | 同一 href 的转载只算一个独立组，两条正文观察保留。直接锚点、可见 URL、按最终 URL 解析的相对链接及同目标不同 fragment 均通过。 |
| R2-B 无关链接 | 原提取把整个段落的链接都视为原始来源候选。现在从来源声明的直接锚点值提取目标，后续独立句子保留为普通正文。 | 隐私链接不构成原始身份，两页的 `originalSourceUrl` 均为 `null`。共享普通正文链接的两家原创发布者仍可独立计数。 |

新报告使用 `market-report-v3`。上下文增加 `atEndOfBlock`，保存受限摘录在原块中的位置，即使其他摘录因片段上限未被选择，也不会把限定跳绑到更早读数。v3 开启独立的 `inputHash` 系列，首次研究为版本 1。已保存的 v1、v2 仍按各自原判定与 ID 读取。默认回归同时重启回读两份实际旧快照并对比文件字节。R3 同国别名冲突的代码及其他比较维度保持既有策略，继续通过原例和本轮扩展对照。

### 本机 HTTP 实测

新包的五个用例均经过 `POST → JSON 文件 → GET → 普通 POST 缓存 → 服务重启 GET`。每次新研究实际调用 6 次搜索、2 次页面、0 次模型；缓存和 GET 无新增调用。

| 用例 | 补修后结果 |
| --- | --- |
| 无限定对照 | `69434ddd-850e-4ee6-8f2a-6f45ced57a3b` 为 `complete`，正常定量事实保留。 |
| R1-A | `b0d4ff8b-9fea-4de0-a246-503fc1f01621` 为 `partial`，否定对应的 2.4 留在原文，另一页渠道观察保留。 |
| R1-B | `d0b29980-1f84-4682-ac63-39dba5f1f0ed` 为 `complete`，唯一数字事实为 2023 年 3.6。 |
| R2-A | `bc0eb4dc-de16-4e0b-bb62-2762248505e2` 为 `partial`，两个不同标题指向同一原始 URL，只计一个独立组。 |
| R2-B | `c7d12e41-9515-4b58-9c84-8347e31f44b0` 为 `partial`，两页原始主体均未确认，保留两条观察。 |

### 验证和交付

| 实际命令或范围 | 结果 |
| --- | --- |
| `node "$reviewDir/run-review.mjs" "$repo"` | 新包 35/35，退出 0。 |
| 同包 `previous-review/run-review.mjs`、`previous-review/optional-model-config-regression.mjs` | 原 18/18、原 C1 3/3，均退出 0。 |
| `REVIEW_MODES=local,openai,local_fallback` 和 `REVIEW_PERSIST=1`，执行原包 `qualifier-regression.mjs` | 39/39，保存及新仓库实例回读通过。模型是内存替身。 |
| 历史仓库兼容探针 | 分别从 `11571b3` 和 `5e775ca` 的临时源码归档实际生成两版旧快照。辅助脚本的临时副本只调整旧/新配方断言，每轮 11 类、44 份旧版及新版报告通过重启回读和文件字节核对，缓存和 GET 额外调用均为 0。 |
| `npm test` | Node.js 24.14.0 / npm 11.9.0，496 项通过、失败 0。默认回归新增 11 项证据对照和 4 项回环 HTTP 用例。 |
| 实际 Node.js 18.0.0 | 依 `package.json` 顺序执行全量回归的 62 个脚本入口，全部退出 0，TAP 汇总 494 通过、失败 0。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 5 个变更脚本及两类差异检查通过。 |

C1 的 Fetch 禁用端口附加探针实测正常请求 1/1、连接发出后失败 2/2，原无 hook 对照一致。`6667` 在本地被拒绝时仍为实收 0、报告 2，作为 P3 非阻断遗留。前端和共享采集层无本轮变更，Chromium 未复跑。

开工与收尾比对原 `.gitignore` 和 `docx/` 的 47 个文件路径及 SHA-256，其中 8 个为 ZIP，全部一致。原工作区仍在 `codex/recon-m0`，原 `.gitignore` 未暂存，原暂存区为空。本轮以独立提交推送 `codex/recon-m3-1`，用 `git rev-parse HEAD` 和 `git ls-remote --heads origin refs/heads/codex/recon-m3-1` 核对引用。

本轮使用隔离固定样本和本机 HTTP。真实 Provider、人工业务核查、部署及 M3.2 留待后续，当前停在 M3.1 等待复审。

## R2-C/R2-D 来源声明边界复审补修

2026-12-03 从 `codex/recon-m3-1` 的 `1cf36ad03a13bd71228dff47be7dc53b3f3ccb9c` 续作。本地 HEAD 与实际 GitHub 分支引用一致，任务工作树开工时干净，暂存区为空。按锁文件离线安装依赖，将 `Recon_AI_M3_1_1cf36ad_review_cases.zip` 原样解压到临时目录，并按包内清单核对 66 个文件。修复前原样运行 12 项，报告级 5/8、回环 HTTP 2/4，总计 7 通过、5 失败，退出 1，执行器无异常。

| 缺陷 | 根因与补修 |
| --- | --- |
| R2-C 多候选声明 | 旧规则把首个锚点标签末尾的句点当作声明终止。新规则同时检查锚点外的结构，仍有后续候选时保留原始声明，原始目标保持未知。有句点和无句点的对照均保留两条市场观察。 |
| R2-D 锚点外空白和句点 | 旧规则仅匹配紧贴锚点的句末标点。新规则在检查锚点外的结束标点前忽略空白，保留直接锚点的安全 URL。两个不同 URL 计两组，同目标的不同显示标题计一组。随后独立句子的普通链接保持正文证据。 |

### 本机 HTTP 与历史快照

原包四项均实际执行 `POST → 磁盘 JSON → GET → 普通 POST 缓存 → 服务重启 GET`。每次新研究实收并记录 6 次搜索、2 次页面、0 次模型请求，缓存和 GET 无新增调用，回读对象等于首次保存值。四例均保留两条观察，`materialGaps` 为空。

| 用例 | 审查基线 v3 | 修复版 v4 和实际报告 ID |
| --- | --- | --- |
| 直接锚点正向对照 | `complete`，2 组，两个明确原始 URL | `complete`，2 组，原始 URL 一致。`336a57ac-071a-4510-b419-29169df35ed5` |
| 不带句点的多候选 | `partial`，0 组，两个 `null` | `partial`，0 组，两个 `null`。`10cacdf0-6b9a-41d5-9f44-2b0b2020aa32` |
| R2-C 带句点的多候选 | `complete`，2 组，误选 `https://first-original.example/report` 和 `https://second-original.example/report` | `partial`，0 组，两个 `null`，原始声明和两条观察均保留。`196db153-8808-48e1-85c6-b0b30cdd39fa` |
| R2-D 锚点后空白及句点 | `partial`，0 组，两个 `null` | `complete`，2 组，分别保存 `https://first-original.example/report` 与 `https://second-original.example/report`。`3134e945-397e-428d-a7b4-ca521db0f60d` |

新报告采用 `market-report-v4` 的独立 `inputHash`。同输入首次生成 v4 为第 1 版，`previousReportId` 为 `null`。失败刷新以本轮证据生成第 2 版，只连接 v4 的第 1 版。v1、v2、v3 保留各自的校验语义。用 `11571b3`、`5e775ca`、`1cf36ad` 的真实源码归档生成历史快照，并纳入原包提供的 v3 正向直接锚点和错误多候选报告。仅在临时副本适配兼容探针以覆盖 v3 历史和 v4 预期。实测 22 类场景、134 份旧快照、44 份新快照，共 178 份报告。356 次本机 GET（含重启回读）及对应仓库回读通过，ID、事实、引文、时间、来源上下文、状态和文件字节均一致。66 次缓存回读的计量为零，所有 GET 和缓存均无新增采集。

### 验证与交付

| 实际检查 | 结果 |
| --- | --- |
| 原样运行本轮 `run-review.mjs` | 12/12，通过报告级 8/8 和回环 HTTP 4/4，退出 0。 |
| 旧包 `prior/35/run-review.mjs` 及其 `previous-review` 两个入口 | 原 35/35、旧 18/18、原 C1 3/3，均退出 0。覆盖已有 R1、R2、R3 正反例。 |
| `support/r1-adjacent.mjs` 及 `qualifier-regression.mjs` | R1 邻接 14/14。`REVIEW_MODES=local,openai,local_fallback` 与 `REVIEW_PERSIST=1` 的保存回读 39/39，模型使用内存替身。 |
| `npm test` | Node.js 24.14.0 / npm 11.9.0，500 项通过、0 失败，退出 0。新增 2 项报告级检查和 2 项本机 HTTP 检查。 |
| 实际 Node.js 18.0.0 | 依序执行 `package.json` 默认测试链的全部 62 个 `node` 入口。全部退出 0，TAP 汇总 498 项通过、0 失败。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 四个变更脚本和工作区、暂存区差异检查通过。 |

源码变更为 `src/market-research/page-context.js` 和 `src/market-research/report-model.js`。默认回归变更为 `test/market-research/grounding-regression.test.mjs` 和 `test/runtime/market-grounding.test.mjs`。本交接文件用独立文档提交记录实现提交的远端回执。实现提交为 `94858a733be9de20c6c1ea19b1321b293706d2cd`，推送后使用 `git ls-remote --heads origin refs/heads/codex/recon-m3-1` 查询到的实际远端 SHA 为 `94858a733be9de20c6c1ea19b1321b293706d2cd`。[GitHub 实现差异](https://github.com/MCpaiqi/Recon-AI/compare/1cf36ad03a13bd71228dff47be7dc53b3f3ccb9c...94858a733be9de20c6c1ea19b1321b293706d2cd)

收尾复核原 `.gitignore` 与 `docx/` 的 50 个路径及 SHA-256，其中含 9 个 ZIP。全部与本轮开工记录一致，原工作区仍在 `codex/recon-m0`，原 `.gitignore` 未暂存，原暂存区为空。发布实现提交后，任务工作树干净。记录远端回执的文档提交随后按同样方式推送和核实。

本轮在隔离固定样本及本机 HTTP 上验收。后端改动限于市场来源边界及配方兼容，Chromium 和 C1 禁用端口 P3 附加探针未复跑。真实 Provider、人工业务验收、部署及 M3.2 留待后续。当前停在 M3.1 等待复审。

## R2-E 来源句界复审补修

2026-12-03 从 `codex/recon-m3-1` 的 `647a1583156ce1214f623c4e2705bb7462f186fb` 续作。开工时本地 HEAD 与实际 GitHub 任务分支引用一致，任务工作树干净，暂存区为空。按锁文件离线安装后，将 `Recon_AI_M3_1_647a158_review_cases.zip` 解压至临时目录，验证清单中的 74 个文件。原包在基线上实测报告级 6/9、本机 HTTP 2/4，合计 8 通过、5 失败，退出 1，执行器无异常。

旧句界规则只识别锚点外的结束标点，把锚点内句点后的独立句连入来源声明。当前沿用可见文本句界，结合两个锚点之间的文字判断相邻链接是否仍在同一来源声明内。锚点内外的句点都能结束明确的单一来源声明，普通后句独立保存。直接相邻或通过并列词连接的下一锚点仍视为可能的来源候选，保留 R2-C 的不确定性。R2-D 的锚点外空白对照继续通过。

### 本机 HTTP 对照

四例均实际执行 `POST → 磁盘 JSON → GET → 普通 POST 缓存 → 重启 GET`，回读对象等于首次保存值。每次新研究实际并记录 6 次搜索、2 次页面、0 次模型请求。GET 与缓存无新增调用。

| 用例 | 基线 v4 | 修复版 v5 和实际报告 ID |
| --- | --- | --- |
| 锚点内句点，后接普通句 | 来源名混入 `See our methods`，URL 均为 `null`，0 组，`partial` | 来源名为 `Market report`，`See our methods.` 独立保留，2 组，`complete`。`fa891a83-c6da-4719-9a6b-f902aa3c9ca1` |
| 锚点内句点，后接同段市场正文 | 来源 URL 均为 `null`，0 组，`partial`。两条事实值与 quote 含来源前缀，状态为 `inferred/unknown` | 2 组，`complete`。事实值与 quote 均为独立市场原句，状态为 `supported`，国家适用性为 `target`，范围缺口消失。`d3b7c15d-809a-4808-b6e2-3220fc7637f6` |
| 锚点外句点，后接普通句 | 2 组，`complete`，普通后句独立保留 | 同样为 2 组、`complete`，后句独立保留。`2d10d54b-1315-42e1-b775-c65c8be562ed` |
| 锚点外句点，后接同段市场正文 | 2 组，`complete`，两条事实为 `supported/target` | 同样为 2 组、`complete`、`supported/target`，事实原句及逐值 quote 完整。`ed0523e8-048e-44a8-b887-64024ba9c127` |

四个 v5 回环样本保留 `https://first-original.example/report` 与 `https://second-original.example/report` 两个原始目标。报告级同目标对照保留一个共同 URL 并计为一组，返回 `partial`。

### 历史及缓存

新增 `market-report-v5` 独立哈希。新系列首次为版本 1，`previousReportId` 为 `null`，失败刷新以本轮证据保存版本 2 并只连接本系列。隔离环境从 `11571b3`、`5e775ca`、`1cf36ad` 的 Git 源码归档各生成 8 份 v1、v2、v3 报告。另从原包的 4 个 v4 HTTP 响应按仓库序列化格式写入原始报告对象，包含来源丢失、来源前缀混入事实及两份正常对照。临时适配兼容脚本，仅更新路径、v5 预期及 v4 样本对照。

8 类场景合计读取 28 份历史及 16 份新报告。88 次 API GET 和仓库回读、5 次重启及 24 次零用量缓存全部通过。存档对象和值、引用、时间、来源上下文、原有状态及文件字节一致，原包 4 个 v4 响应文件字节一致。GET 与缓存实际新增调用为 0。

### 验证与交付

| 实际检查 | 结果 |
| --- | --- |
| 本轮原包 `run-review.mjs` | 13/13，报告级 9/9，完整本机 HTTP 4/4，退出 0。 |
| 上轮原 ZIP 及嵌套原包 | 上轮 12/12，旧 35/35、18/18、原 C1 3/3。嵌套 ZIP 与原件的 SHA-256 一致。 |
| R1 邻接及三个内存模型模式 | 14/14，`local,openai,local_fallback` 的保存回读 39/39。R3 的同国别名冲突对照继续通过。 |
| `npm test` | Node.js 24.14.0 / npm 11.9.0，504 项通过、0 失败。新增 2 项报告级、2 项 HTTP 默认回归。 |
| 实际 Node.js 18.0.0 | 按 `package.json` 顺序运行全部 62 个默认 `node` 入口，全部退出 0，TAP 共 502 项通过、0 失败。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 4 个变更脚本和两类差异检查通过。 |

变更涉及 `src/market-research/page-context.js`、`src/market-research/report-model.js`、`test/market-research/grounding-regression.test.mjs`、`test/runtime/market-grounding.test.mjs` 及本交接文件。实现提交 `569b0b70c33152093509f269c959343ab7c7039b` 推送至 `MCpaiqi/Recon-AI` 的 `codex/recon-m3-1`，`git ls-remote --heads origin refs/heads/codex/recon-m3-1` 实际回执同为 `569b0b70c33152093509f269c959343ab7c7039b`。本文件用独立文档提交留存回执。[GitHub 实现差异](https://github.com/MCpaiqi/Recon-AI/compare/647a1583156ce1214f623c4e2705bb7462f186fb...569b0b70c33152093509f269c959343ab7c7039b)

原工作区 `.gitignore` 与 `docx/` 的 53 个路径及 SHA-256 一致，含 10 个 ZIP。原 `.gitignore` 仍未暂存，原暂存区为空。实现推送后任务工作树干净。验证采用隔离固定样本和本机 HTTP，未涉及真实 Provider、人工业务验收或部署。因本轮仅改后端，Chromium 未复跑，C1 禁用端口 P3 仍留待后续。当前停在 M3.1 等待复审。

## R2-C 多候选来源大小写复审补修

本轮从 `codex/recon-m3-1` 的 `051bafb7d67a7356a6c69e295820f20f7c1c5417` 续作。本地 HEAD 与实际 GitHub 分支引用一致，任务工作树与暂存区干净。按锁文件离线安装后，将 `Recon_AI_M3_1_051bafb_review_cases.zip` 原样解压至临时目录并核对清单中的 35 个文件。原包在基线实测 9 通过、3 失败，报告级 6/8、本机 HTTP 3/4，退出 1，执行器无异常。

此前锚点内句点加大写字母能产生候选句界，连接词枚举未匹配时就把第二个链接排除出来源声明。现在锚点内标点之后还有链接时，需要由明确的独立引用句开头支持拆句。既有锚点外结束标点仍可直接结束声明。没有足够依据的连接文字保留在原来源声明中，URL 保持未知。大小写、内联包装或其他未识别的连接短语均可保留这种不确定性。独立引用句和无后续链接的同段市场正文继续按现有句界独立提取。

### 本机 HTTP 与历史快照

四例均实际验证 `POST → 磁盘 JSON → GET → 普通 POST 缓存 → 重启 GET`。每个新研究实际并记录搜索 6、页面 2、模型 0，缓存和 GET 无新增调用。四例均保留两条市场原句及逐值引用、`supported` 和国家 `target`，`materialGaps` 为空。

| 用例 | 审查基线 v5 | 补修版 v6 与实际报告 ID |
| --- | --- | --- |
| 多候选大小写反例 `And also` | 错误 `complete`，2 组，选定 `https://first-original.example/report` 和 `https://second-original.example/report` | `partial`，0 组，两个 `null`，保留完整原声明。`05502103-3cae-4e88-9844-38843ad40339` |
| 小写 `and also` | `partial`，0 组，两个 `null` | 同样 `partial`、0 组，`59334221-d9fa-44ef-8ed4-b3ebbaf63838` |
| 单独 `And` | `partial`，0 组，两个 `null` | 同样 `partial`、0 组，`9c44f170-f46d-453a-983e-f3e9c8340844` |
| 直接来源后接普通独立句 | `complete`，2 组，普通后句独立 | 保留 `https://first-original.example/report` 和 `https://second-original.example/report`，`complete`、2 组，普通后句独立。`64f311c5-d43e-4248-8649-a929cea1bae7` |

v6 使用独立 `inputHash`。同输入首份新报告为版本 1，`previousReportId` 为 `null`。失败刷新保存本轮采集结果为版本 2，前驱指向同一 v6 系列。历史校验保持原配方语义。临时兼容脚本通过真实 Git 源码归档各生成 8 份 v1、v2、v3，按仓库格式保留 4 份原包 v4 和 2 份 v5 HTTP 报告对象。v5 的错误 `complete` 样本 `aae7ffba-ed5d-4a67-9bd5-d1da437fabf0` 与正常普通后句样本 `2e01aacf-a3e1-4e9e-9da5-0b974df635b2` 均按原 ID 读取。

10 类场景验证 30 份历史及 20 份新报告。100 次实际 GET 和 100 次仓库回读、7 次服务重启及 30 次零用量缓存通过。报告完整对象与存档字节一致，6 个归档的 HTTP 响应文件字节一致。GET、缓存均无新增采集。

### 验证与交付

| 实际执行 | 结果 |
| --- | --- |
| 本轮原包 `run-review.mjs` | 12/12，报告级 8/8、HTTP 4/4，退出 0。 |
| 嵌套历史原包与原 C1 | 上轮 13/13，再前一轮 12/12，旧 35/35、18/18、C1 3/3。两个嵌套 ZIP 与原件 SHA-256 一致。 |
| R1 邻接与三种内存模型模式 | 14/14，`local,openai,local_fallback` 保存与回读 39/39，旧 R3 冲突对照继续通过。 |
| 完整 `npm test` | Node.js 24.14.0 / npm 11.9.0，507 项通过、0 失败。新增 1 项报告级及 2 项 HTTP 默认回归。 |
| 实际 Node.js 18.0.0 | 按 `package.json` 顺序运行全部 62 个默认 `node` 入口，全部退出 0，TAP 505 项通过、0 失败。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 4 个变更脚本和工作区、暂存区差异检查通过。 |

变更涉及 `src/market-research/page-context.js`、`src/market-research/report-model.js`、`test/market-research/grounding-regression.test.mjs`、`test/runtime/market-grounding.test.mjs` 以及本记录。实现提交 `2729cdab025213bed27532956fed7637bc881665` 已推送到 `MCpaiqi/Recon-AI` 的 `codex/recon-m3-1`，以 `git ls-remote --heads origin refs/heads/codex/recon-m3-1` 查询的实际远端 SHA 为 `2729cdab025213bed27532956fed7637bc881665`。本文件以独立文档提交留存回执。[GitHub 实现差异](https://github.com/MCpaiqi/Recon-AI/compare/051bafb7d67a7356a6c69e295820f20f7c1c5417...2729cdab025213bed27532956fed7637bc881665)

原工作区 `.gitignore` 与 `docx/` 共 55 个路径及 SHA-256 一致，包含 11 个 ZIP。原 `.gitignore` 未暂存，原暂存区为空，任务工作树在实现推送后干净。验证使用隔离固定样本与本机 HTTP。因本轮仅改后端，Chromium 未复跑。C1 禁用端口 P3、真实 Provider、人工业务验收和部署留待后续。当前停在 M3.1 等待复审。

## R2-E 同段正文带链接复审补修

本轮从 `codex/recon-m3-1` 的 `9ffaa61773a1e65062a18d4492ac99d3935ad151` 续作，本地和实际 GitHub 引用一致，任务工作树和暂存区干净。按锁文件离线安装依赖后，在代码目录之外解压 `Recon_AI_M3_1_9ffaa61_review_cases.zip`，核对包内 55 个文件的 SHA-256。原包基线实测报告级 2/3、本机 HTTP 2/3，总计 4 通过、2 失败，退出 1，执行器无异常。

旧规则把同段后续锚点视为可能的声明续文。正文添加链接后，判定只有在普通引用句开头匹配时才可分句，导致市场原句混入来源。现在记录后续锚点在可见文本中的起止位置，结合锚点所在句和现有目标市场、产品事实判定，识别正文内的链接。已有明确结束标记及独立引用句继续独立提取。无法证明独立成句的多候选来源仍保留完整声明和未知 URL。

### 本机 HTTP 对照

三例均实际执行 `POST → 磁盘 JSON → GET → 普通 POST 缓存 → 重启 GET`。每次新研究实际并记录搜索 6、页面 2、模型 0。GET 与缓存无新增调用，回读对象及存档字节一致。

| 结构 | 审查基线 v6 | 修复版 v7 与实际报告 ID |
| --- | --- | --- |
| 来源句点在锚点内，正文无链接 | `complete`、2 组、原事实及引文 | 同样 `complete`、2 组。`0ce047b4-8c8c-40ee-af22-998d458cd56e` |
| 来源句点在锚点内，正文名词带链接 | `partial`、0 组、两个 `null`。事实和 quote 含来源前缀，`inferred/unknown`，出现 `MARKET_SCOPE_UNRESOLVED` | `complete`、2 组、两个原始来源 URL。事实及唯一 quote 均为原市场句，`supported/target`，范围缺口消失。`9aa5d270-2d1f-42c3-b94f-5780f9a25e12` |
| 来源句点在锚点外，正文名词带链接 | `complete`、2 组、原事实及引文 | 同样 `complete`、2 组。`678d0345-9741-46e0-9d54-be0350046178` |

三个 v7 对照均保留 `https://first-original.example/report` 和 `https://second-original.example/report`，两条事实及其引文精确匹配市场原句。先前 R2-C 大小写和内联包装、R2-D 锚点外空白、R2-E 独立普通后句和同段正文对照继续通过。

### 历史及缓存

新报告使用 `market-report-v7` 独立 `inputHash`。同输入首次生成版本 1，前驱为 `null`。失败刷新仅连接本 v7 系列的版本 1，普通缓存使用本次保存的版本 2。历史校验语义按原配方保留。

在临时副本适配历史探针，使用包内 v1–v4 的 8 份原存档和 v5、v6 的 4 份原 HTTP 报告，后者按仓库格式序列化。12 份历史均按原 ID 回读，包括错误 v6 `partial` 样本 `38977bf3-96d5-4216-a090-906a72b39752` 和正常 v6 样本 `33214e07-76d7-44bd-b1ba-51fedcd4882d`。使用实际历史源码的校验器交叉校验，原值、事实、引用、时间、来源上下文、状态及字节一致。

4 个隔离场景同时验证 8 份新 v7 报告、56 次实际 GET、56 次仓库回读、4 次重启、12 次零用量缓存。60 次文件字节检查和 176 次完整对象比较通过，原 HTTP 归档与原清单逐字节一致。

### 验证与交付

| 实际执行 | 结果 |
| --- | --- |
| 本轮原包 `run-review.mjs` | 6/6，报告级 3/3、HTTP 3/3，退出 0。 |
| 嵌套原包和 C1 | 上轮 12/12，历史 13/13、12/12、35/35、18/18、C1 3/3。三份嵌套 ZIP 与原件 SHA-256 一致。 |
| R1 邻接和三种模型模式 | 14/14，`local,openai,local_fallback` 固定样本及保存回读 39/39。R3 冲突对照继续通过。 |
| 完整 `npm test` | Node.js 24.14.0 / npm 11.9.0，509 项通过、0 失败。新增 1 项报告级结构对照和 1 项本机 HTTP 默认回归。 |
| 实际 Node.js 18.0.0 | 按 `package.json` 依次执行默认回归的 62 个 `node` 入口，全部退出 0，TAP 507 项通过、0 失败。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 5 个变更脚本及两类差异检查通过。 |

变更涉及 `src/market-research/acquisition.js`、`src/market-research/page-context.js`、`src/market-research/report-model.js`、`test/market-research/grounding-regression.test.mjs`、`test/runtime/market-grounding.test.mjs` 与本记录。实现提交 `16b8b3f52f8eaef82836a070864976dbbe55016f` 已推送到 `MCpaiqi/Recon-AI` 的 `codex/recon-m3-1`，`git ls-remote --heads origin refs/heads/codex/recon-m3-1` 实际回执同为 `16b8b3f52f8eaef82836a070864976dbbe55016f`。本文件以独立文档提交留存回执。[GitHub 实现差异](https://github.com/MCpaiqi/Recon-AI/compare/9ffaa61773a1e65062a18d4492ac99d3935ad151...16b8b3f52f8eaef82836a070864976dbbe55016f)

原工作区 `.gitignore` 和 `docx/` 的 57 个路径及 SHA-256 一致，含 12 个 ZIP。原 `.gitignore` 未暂存，原暂存区为空，任务工作树在实现推送后干净。验证限于隔离固定样本和本机 HTTP。因改动仅涉及后端，Chromium 未复跑。C1 禁用端口 P3、真实 Provider、人工业务验收及部署留待后续。当前停在 M3.1 等待复审。

## R2-C 来源候选主题复审补修

本轮从 `codex/recon-m3-1` 的 `fba8e68e5dc21918ec6d0fa53276210287bc16de` 续作。本地 HEAD 与实际 GitHub 引用一致，任务工作树干净，暂存区为空。按锁文件离线安装后，将 `Recon_AI_M3_1_fba8e68_review_cases.zip` 原样解压至临时目录，核对包内 60 个文件的 SHA-256。原包基线实测报告级 2/3、回环 HTTP 2/3，合计 4 通过、2 失败，退出 1，执行器无异常。

旧规则在候选链接后发现国家与产品匹配时，可以将整个续文判作独立市场句。主题说明符合这两个条件，导致首个来源 URL 被误确认，并多出两条主题事实。新规则在识别独立市场正文前处理明确的并列来源关系，报告名与主题保留在完整来源声明。事实提取和新报告校验使用同一个来源声明分类，保留声明作为归属证据，同时仅从正文提取市场事实。

### 本机 HTTP 对照

三例均实际完成 `POST → 磁盘 JSON → GET → 普通 POST 缓存 → 重启 GET`，保存结果、回读对象和存档字节一致。每个新研究实际并记录搜索 6、页面 2、模型 0，缓存和 GET 无新增调用。

| 结构 | 审查基线 v7 | 修复版 v8 及实际报告 ID |
| --- | --- | --- |
| 原 `And also`，无主题 | `partial`，两条事实、两个 URL 未知、0 组 | 同样 `partial`、两条市场事实、0 组，保留完整来源声明。`b844c6f2-c7ef-4dd7-b87e-3ec4746379de` |
| 主题在第二锚点外 | `partial`，四条事实。两条主题被标为 `supported/target`，首个候选 URL 被确认，独立来源 1 组 | `partial`，仅两条市场事实，两个 `originalSourceUrl` 为 `null`、0 组。完整声明含主题，并保留归属引用。`cc633669-84a2-40c4-bb26-1fa23dd3ffce` |
| 相同可见文字，主题在第二锚点内 | `partial`，两条事实、两个 URL 未知、0 组 | 与主题在锚点外一致，保持两条市场事实及完整来源声明。`fcd204f1-8087-4a80-bb00-c69b85c0c8c5` |

修复后三例的两条市场事实均保留原值、唯一原文 quote、`supported` 及国家 `target`。R2-E 同段正文带链接仍保留两个事实和两个原始 URL，报告保持 `complete`。有限结构矩阵 6/6，覆盖两处正文链接、内联包装及数值正文的正向对照。

### 历史及缓存

新报告采用 `market-report-v8` 的独立哈希和版本链。首次生成版本 1，`previousReportId` 为 `null`。失败刷新将本轮结果保存为版本 2，仅连接自己的 v8 前驱，普通缓存及重启后的缓存均采用版本 2。

在临时副本适配历史探针，取原包实际保存的 12 份 v1–v6 历史存档，以及原包 v7 错误主题样本 `73b29869-4574-41b5-9208-a75e1355921b` 和正常带链接正文样本 `c2fef1b1-ef8f-4300-9dbd-857d9c51f0e7`。各历史配方用原源码验证，14 份报告按原 ID 回读。错误 v7 报告仍为四条事实及两个被确认的 URL，完整对象、证据与存档字节均一致。

两个隔离场景实际新建 4 份 v8 报告，完成 52 次 HTTP GET、52 次仓库回读、2 次重启及 6 次零用量缓存。54 次文件字节比较和 162 次完整对象比较通过，原历史存档、HTTP 归档及清单逐字节一致。

### 验证与交付

| 实际执行 | 结果 |
| --- | --- |
| 本轮原包 `run-review.mjs` | 6/6，报告级 3/3、HTTP 3/3，退出 0。 |
| 嵌套原包及原 C1 | 上轮 6/6，大小写 12/12，历史 13/13、12/12、35/35、18/18、C1 3/3。四份嵌套 ZIP 均与原件 SHA-256 一致。 |
| R1 邻接及三种模型模式 | 原 14/14，`local,openai,local_fallback` 的固定样本及保存回读 39/39。R3 冲突对照继续通过。 |
| 完整 `npm test` | Node.js 24.14.0 / npm 11.9.0，511 项通过、0 失败。新增 1 项报告级结构对照和 1 项本机 HTTP 默认回归。 |
| 实际 Node.js 18.0.0 | 按 `package.json` 依序执行 62 个默认 `node` 入口，全部退出 0，TAP 509 项通过、0 失败。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 4 个变更脚本及两类差异检查通过。 |

变更涉及 `src/market-research/page-context.js`、`src/market-research/report-model.js`、`test/market-research/grounding-regression.test.mjs`、`test/runtime/market-grounding.test.mjs` 和本记录。实现提交 `67992fcb4007898b4543cc59f686ccf0f42b78e4` 已推送到 `MCpaiqi/Recon-AI` 的 `codex/recon-m3-1`，`git ls-remote --heads origin refs/heads/codex/recon-m3-1` 实际回执同为 `67992fcb4007898b4543cc59f686ccf0f42b78e4`。本文件以独立文档提交留存回执。[GitHub 实现差异](https://github.com/MCpaiqi/Recon-AI/compare/fba8e68e5dc21918ec6d0fa53276210287bc16de...67992fcb4007898b4543cc59f686ccf0f42b78e4)

原工作区 `.gitignore` 与 `docx/` 的 60 个路径及 SHA-256 一致，含 13 个 ZIP。原 `.gitignore` 未暂存，原暂存区为空，任务工作树在实现推送后干净。验证限于隔离固定样本和本机 HTTP。因改动仅涉及后端，Chromium 未复跑。C1 禁用端口 P3、真实 Provider、人工业务验收及部署留待后续。当前停在 M3.1 等待复审。

## R2-E 协调开头的市场正文复审补修

本轮从 `codex/recon-m3-1` 的 `63be2b470178b9a2da7cc0a8d3ff364eac3a92a4` 续作。本地 HEAD 与 GitHub 实际引用一致，任务工作树干净，暂存区为空。按锁文件离线安装后，将 `Recon_AI_M3_1_63be2b4_review_cases.zip` 原样解压到源码目录之外，逐一核对包内 65 个文件的 SHA-256。基线原包报告级 2/3、回环 HTTP 2/3，合计 4/6，退出 1，`harnessError: false`。

此前只检查锚点之间的文字是否以并列连词开头，因此也把带有完整市场陈述的链接正文合并到来源声明中。随后来源过滤器排除合并后的记录。现在仅当两锚点间的全部文字是连接语时应用并列来源保护。带有正文的段落继续由现有独立市场句规则判定。来源声明过滤保留在 v8、v9 的事实提取及校验中，旧配方继续按原规则回放。

### 五类结构与本机 HTTP

| 结构 | 修复版结果 |
| --- | --- |
| 只有候选来源主题 | 来源声明及归属引文保留，两个来源 URL 未知、0 组、0 事实、`unavailable`。 |
| 来源主题后接同段实际正文 | 完整来源主题保留，两条独立市场事实及唯一引文正确，来源 URL 未知、0 组、`partial`。 |
| 普通带链接正文 | 两条原事实及引文、两个直接来源 URL、2 组、`complete`。本机报告 `aa3635d5-3b1a-4c00-9f61-56afab1d358a`。 |
| `And also` 完整正文，来源句点在锚点内 | 基线为 0 事实、两个 `null`、0 组、`unavailable`。v9 恢复两条正文及唯一引文、`supported/target`、两个直接来源 URL、2 组、`complete`。本机报告 `dfdb8c7e-e21b-4203-b012-b39d9aaf0fb6`。 |
| 相同可见文字，来源句点在锚点外 | 与锚点内对照的事实、来源和状态一致。本机报告 `3f52fd19-630a-403a-9532-7b446cf19371`。 |

三个原包 HTTP 用例均实际完成 `POST → 磁盘 JSON → GET → 普通 POST 缓存 → 重启 GET`，完整对象和存档字节一致。每次新研究实际并记录搜索 6、页面 2、模型 0，GET 和缓存无新增采集。候选主题置于第二锚点内外的上轮结构矩阵继续通过 6/6。

### 历史及缓存

新报告采用 `market-report-v9` 的独立哈希及版本链。同一输入首次生成版本 1，`previousReportId` 为 `null`。失败刷新保存版本 2，仅连接本系列，普通缓存与重启后的缓存均采用最新已存版本。

使用包内 14 份 v1–v7 实际存档及两份 v8 HTTP 报告，后者按仓库格式序列化。16 份历史报告通过各自 Git 源码快照与当前校验器，按原 ID 回读。包括仍为零事实、`unavailable` 的 v8 错误报告 `88652d25-1d03-4a5c-a2b9-42524c8dc178` 和正常 v8 对照 `e72b182e-6a4c-4f78-8b1e-b703d19e7962`。

两个隔离存储实际生成 4 份 v9 报告。40 次 HTTP GET、40 次仓库回读、2 次重启、6 次零用量缓存和 40 次存档字节比较通过。历史完整对象、原文件、HTTP 归档和清单均一致。GET 与缓存新增调用为 0，同一输入的九代配方哈希均独立。

### 验证与交付

| 实际执行 | 结果 |
| --- | --- |
| 本轮原包 `run-review.mjs` | 6/6，报告级 3/3、HTTP 3/3，退出 0。 |
| 上轮及嵌套原包、原 C1 | 来源主题 6/6、正文链接 6/6、大小写 12/12、历史 13/13、12/12、35/35、18/18、原 C1 3/3。五个嵌套 ZIP 与原件 SHA-256 一致。 |
| 五类结构对照及上轮结构矩阵 | 本轮 5/5，临时副本仅适配执行路径并检查全部期望。上轮 6/6。 |
| R1 邻接及三种内存模型 | 14/14、`local,openai,local_fallback` 保存回读 39/39。R3 冲突对照继续通过。 |
| 完整 `npm test` | Node.js 24.14.0 / npm 11.9.0，513 项通过、0 失败。新增 1 项报告级对照和 1 项本机 HTTP 默认回归。 |
| 实际 Node.js 18.0.0 | 按 `package.json` 依序执行全部 62 个默认 `node` 入口，全部退出 0，TAP 511 项通过、0 失败。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 4 个变更脚本及两类差异检查通过。 |

变更涉及 `src/market-research/page-context.js`、`src/market-research/report-model.js`、`test/market-research/grounding-regression.test.mjs`、`test/runtime/market-grounding.test.mjs` 及本记录。实现提交 `41abec4bd56cfdf1a5f80a96cc0cd3e7ac2380a8` 已推送到 `MCpaiqi/Recon-AI` 的 `codex/recon-m3-1`，`git ls-remote --heads origin refs/heads/codex/recon-m3-1` 实际回执同为 `41abec4bd56cfdf1a5f80a96cc0cd3e7ac2380a8`。本文件以独立文档提交留存回执。[GitHub 实现差异](https://github.com/MCpaiqi/Recon-AI/compare/63be2b470178b9a2da7cc0a8d3ff364eac3a92a4...41abec4bd56cfdf1a5f80a96cc0cd3e7ac2380a8)

原工作区 `.gitignore` 和 `docx/` 的 63 个路径及 SHA-256 一致，含 14 个 ZIP。原 `.gitignore` 未暂存，原暂存区为空，任务工作树在实现推送后干净。验证限于隔离固定样本和本机 HTTP。因改动仅涉及后端，Chromium 未复跑。C1 禁用端口 P3、真实 Provider、人工业务验收及部署留待后续。当前停在 M3.1 等待复审。
