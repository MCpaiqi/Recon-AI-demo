# Recon-AI M0 基线与交接

## 工作区和运行环境

| 项目 | 实际记录 |
| --- | --- |
| 初始分支与 HEAD | `main`，`8b5d2c24d6f71b4dd0d768117b953994e61a0b08`。与本地记录的 `origin/main` 相同，左右差异为 `0 0`。起始 SHA 与 M0 文档引用一致。 |
| 初始未提交改动 | `git status --short --branch` 显示唯一一处 ` M .gitignore`。该改动增加 `docx/` 忽略项，已保留在工作区。规划与执行文档实际位于 `docx/`，从原文件读取。检查过上级及本轮目标目录，未找到适用的 `AGENTS.md` 或 `AGENTS.override.md`。 |
| 隔离方式 | 先创建原 HEAD 的 detached 工作树，沙箱在其中禁止安装依赖（`EPERM`）。按执行文档改用原工作区内的新分支 `codex/recon-m0`。恢复时重新核对两处检出。隔离工作树当时仍位于原 HEAD，M0 的实施和提交继续使用原工作区的 `codex/recon-m0`。 |
| 本地运行 | Node.js `v24.14.0`，npm `11.9.0`。`npm start` 执行 `node server.js`，默认端口 `3000`，通过 `PORT` 可覆盖。仓库没有已跟踪的部署配置，本地环境设置了端口覆盖。没有执行线上部署或访问线上实例。 |
| 模型和搜索配置 | 对现有本地配置仅检查配置项是否存在。模型密钥、自定义模型端点、SerpApi 密钥均有配置。外部调用均未获本轮实测授权，对应能力实测仍待完成。 |
| 贸易数据和网页抓取 | 本地选择了 `api` 贸易数据提供方，端点和密钥缺失。可选贸易数据因此未配置。网页抓取已随服务器装配，首次实际抓取前为 `configured_untested`。 |

## 页面、操作、接口和数据来源

下表把原 HEAD 核对到的入口和本轮实际接线对应起来。代码检查以 `public/index.html`、`public/app.js`、`server.js` 和 `src/http/lead-discovery-routes.js` 为准。

| 页面与操作 | 请求与处理 | 数据来源或界面状态 |
| --- | --- | --- |
| 全局能力提示 | 初始化和任务结束时 `GET /api/health` → `server.js` | 返回四项独立能力的状态、最近实际检查时间和可用的 HTTP 状态。保留兼容的顶层健康字段。已配置且从未调用时无检查时间。 |
| 总览与快捷入口 | 打开潜客表单或市场调研表单，无任务请求 | 原 HEAD 固定显示 3 个重点机会、2 项进行中、92/88/85 机会分和「已找到 38 个潜在客户」等演示内容。M0 总览以空状态启动。快捷入口由用户明确选择表单，再由表单提交。 |
| 潜客挖掘与示例按钮 | 提交表单 `POST /api/lead-discovery` → `handleLeadDiscoveryRoute` → `LeadDiscoveryEngine.discover()` | 输入来自表单。示例按钮只填入已有示例。引擎仍按产品理解与本地化词汇、HS 分类和国家映射、可用贸易数据和企业搜索、页面或摘要提取、去重、评分及保存的路径执行。模型可使用远程或本地规则。结果写入 `data/lead-discovery/runs/`，企业索引默认写入 `data/lead-discovery/company-index.json`，也可由环境配置覆盖。 |
| 潜客列表、筛选、排序、详情与复制 | 本地渲染当前 run；详情按钮从当前企业载荷读取；复制调用浏览器剪贴板 | 原 HEAD 初始有 The Container Store 等写死的企业，详情点击会向模型尝试补全联系方式。M0 初始名单为空，详情只展示本次已取得的信息。缺失的匹配分在列表和详情显示为 `—`。目录、可公开访问的网站、搜索摘要、可用贸易来源和既有企业索引仍由原引擎处理。后续失败时标记并保留上次可查的企业，有效零结果会清空列表。 |
| 潜客导出、触达与企业背调 | 禁用或明确标为暂未提供，无业务请求 | 原 HEAD 的导出、触达只显示 toast，企业详情有类似背调成功的提示。M0 明确标识 CSV、开发信与触达、企业背调的当前边界。 |
| 智能调研、填入示例 | 提交表单 `POST /api/research` → `generateResearch()` → `normalizeResearchReport()` | 示例只填表。原 HEAD 未知市场回退到美国，使用静态评分、价格带和信号。当前接口保留原响应封装及市场输入，找不到来源时显示 `unavailable` 和具体原因。已识别市场沿用现有市场名称并识别常用英文别名。 |
| 登录、注册、查看与更新个人资料 | `GET /api/auth/me`，`POST /api/auth/register`、`/login`、`/logout`，`PATCH /api/profile` → `server.js` | 按现有本地 `data/users.json` 与进程内会话处理。M0 界面和接口测试使用隔离数据。 |
| 潜客 API 与旧兼容入口 | `GET /api/lead-discovery/countries`、`GET /api/lead-discovery/runs/:id`、已登录的 HS 和 lead 审阅 `PATCH`，另有 `/api/keyword-plan`、`/api/prospects`、`/api/prospect-details` | 国家及映射来自已有 registry/仓库，run 按原 JSON 读取与审阅。关键词保留远程或本地能力，旧 `/api/prospects` 仍返回 `410`。旧详情 API 保留返回封装，仅使用请求传入的信息。缺失的联系方式与评分留空，普通电话号码保留原字段。 |

## 状态约定

- `/api/health` 的 `capabilities` 分别记录 `model`、`search`、`pageFetch`、`tradeData`。`not_configured` 和 `configured_untested` 没有 `checkedAt`。后四种实际调用状态为 `ready`、`error`、`timeout`、`rate_limited`。
- `run.status` 继续用于旧接口。`run.modelMode` 记录本次使用的 `openai`、`local`、`local_fallback` 或 `mixed`。`run.resultStatus` 和 `run.reasons` 独立说明数据完整度。有企业和缺口时为 `partial`。有效检索结束且没有匹配时为 `empty`。检索失败或来源不足时为 `unavailable`。分类缺口随原因返回，缺少国家 HS 映射时可能仍取得企业或确认零结果。
- 对 SerpApi 的 HTTP 200 先检查业务状态。只有提供方明确传回的成功空结果可以确认零结果。错误提示保留错误类型和出现时的 HTTP 状态，省略提供方原始错误文本与凭证。 [SerpApi 状态与错误码](https://serpapi.com/api-status-and-error-codes)
- 模型侧检查 Responses 的失败和未完成状态、Chat Completions 的截断和过滤状态，以及对应任务所需的 JSON 字段。可用的备用协议响应仍可用于本次运行。 [OpenAI Responses API](https://developers.openai.com/api/reference/typescript/resources/responses) · [OpenAI Chat Completions API](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/retrieve/)

## 验证记录

### 代码与现有回归

| 实际命令 | 退出码与结果 |
| --- | --- |
| `git status --short --branch`、`git rev-parse HEAD`、`git rev-list --left-right --count HEAD...origin/main`、`git diff -- .gitignore` | 确认上表起始状态。对照两份任务文档、README、脚本入口、源文件与 `git show` 原 HEAD 内容。 |
| `git archive --format=zip -o <临时归档> HEAD`，`npm ci --no-audit --no-fund --prefer-offline --fetch-retries=0` | 解出原始 HEAD 的干净快照。沙箱安装退出 `1`，`ENOTFOUND registry.npmjs.org`。获准在沙箱外执行同一安装命令后退出 `0`，按锁文件安装 1 个依赖。 |
| 原始快照 `npm test` | 首次在默认沙箱内退出 `1`，本地子进程服务启动超时。使用无模型、搜索及贸易凭证的隔离环境，获准使用本机回环后重跑退出 `0`。21 个 Lead Discovery 单元脚本与 5 个集成或回归入口全部通过。 |
| M0 干净源码快照 `npm test` | 首次完整回归在旧潜客源码断言停止，退出 `1`。断言要求详情按钮调用旧 API，与本轮仅查看已取得的详情冲突。保留旧详情 API，去掉这条源码字符串断言，以真实 HTTP 回归和 Chromium 行为检查覆盖。最终使用 Node.js `v24.14.0`、npm `11.9.0` 从原 HEAD 归档叠加本轮源码和锁定依赖，退出 `0`。原有 26 个检查入口与新增 26 个状态场景全部通过。 |
| `npm run test:report`、`npm run test:security` | 旧详情断言仍阻止完整回归时，独立执行两项均退出 `0`。后来也包含在完整回归中。 |
| Node.js `v18.0.0` `node test/runtime/capability-state.test.mjs` | 从官方发行文件取得 Windows x64 可执行文件并核对 SHA-256。对项目声明的最低 Node.js 版本运行新增状态覆盖，退出 `0`，26 项通过。运行时输出 Fetch 与测试运行器的实验性提示。 |
| `node --check`、`git diff --check` | 退出 `0`，核对修改的 JavaScript 语法以及补丁空白。 |

### 固定样本和浏览器

`npm run test:runtime` 运行 `test/runtime/capability-state.test.mjs`，以实际 HTTP 路由调用 Node 应用。由 `test/runtime/provider-fixture.mjs` 接管外部响应，写入临时存储。独立审查补入复现后，修复前退出 `1`，18 项通过、8 项失败。修复后退出 `0`，26 项通过。以下为固定样本的验收结果。

| 场景 | 实际观察 |
| --- | --- |
| 无密钥 | 健康检查的模型和搜索为 `not_configured`，没有检查时间。本次模型为 `local`。无获准检索来源时，潜客结果为 `unavailable`，含缺搜索配置的原因。 |
| Provider 失败 | 搜索 HTTP 503、HTTP 200 的业务错误及限流错误、超时、无效载荷均无法确认零结果。模型响应不合规或未完成时可走本地回退，备用协议成功时保留远程模式。贸易数据业务错误、响应或记录不合规、尚有未读分页同样无法确认零结果。 |
| 部分结果含企业 | 越南水槽 fixture 保留 `Viet Sink` 企业和来源，运行同时包含 HS 国家映射缺失、搜索失败等实际缺口。该样本的 HS 编码为 `732490`。项目已有 `732410` 的越南映射，故不用于缺映射样本。额外覆盖单条无效搜索链接和后续贸易页失败，两者均保留之前取得的有效企业并记录缺口。 |
| 真实零结果 | fixture 模拟成功检索的空载荷，返回 `empty` 和零企业。一次有效空检索加一次失败的混合情形为 `unavailable`。该验证只证明应用能识别有效的空响应。 |
| 未知市场 | 保留未知市场输入，返回 `unavailable` 和未知市场原因。省略市场及已识别市场而缺来源时也各自返回明确缺口。响应和视图均没有市场分数、价格结论或虚构来源。 |

Chromium 以实际前端、回环服务和固定响应分别检查 1440px 桌面与 390px 手机视口，临时脚本通过 `node <临时目录>/recon-m0-browser-20261202.mjs` 执行，退出 `0`。核对了总览空状态、禁用按钮、示例填表、能力提示、来源不足的报告、展示企业的部分结果、详情中的样本邮箱、缺失匹配分维持空值、调用失败后保留上次企业以及已确认零结果时清空列表。手机视口无横向溢出，检查期间无页面脚本错误。复核 HTTP 分支使用仓库内的 `npm run test:runtime`。

### 真实联网、部署和业务验收

| 事项 | 状态与原因 |
| --- | --- |
| 实际 SerpApi、配置的远程模型、公网站点、贸易 API | 未验收。配置检查和 fixture 分开记录。本轮无真实凭证调用授权，贸易 API 本地端点和密钥也不完整。没有消耗外部额度。 |
| 部署环境 | 未验收。仓库没有已跟踪部署配置，本轮只执行本地验证。 |
| 场景中的证据、归属和联系方式 | 待人工业务验收。计划中的越南不锈钢厨房水槽进口商或分销商、沙特办公家具及阿拉伯语场景均尚未使用真实来源核查。fixture 邮箱只用于检查展示。 |

## M0 收尾复核

收尾从 `codex/recon-m0` 的 `cd37d0d07f3e1bca023d476205367324b618cfdd` 开始。起始唯一未提交改动为原有的 `.gitignore`，其中新增的 `docx/` 忽略项继续保留在原工作区。

- 模型回退原先因 `MODEL_LOCAL_FALLBACK` 进入 `reasons` 而将等价结果降为 `partial`。现在先根据实际资料缺口判断 `resultStatus`，再附上模型回退诊断。无模型密钥以及远程 HTTP 502 后由同一本地规则产出等价结果，两者均为 `complete`。后者仍显示 `local_fallback` 和模型 `error/502`。回退同时出现搜索失败时为 `partial`，仍保留企业及其来源。三个对照的旧 `run.status` 均为 `completed`。
- 越南税则的权威映射只注入测试进程，用于消除无关的种子数据告警。随仓库的 HS 数据和发现策略沿用原实现。
- 网页内容类型、大小及读取失败现在保留已收到的 HTTP 状态。HTTP 失败原因只采用固定说明和状态码。网页用例经过实际 `HttpPageFetcher` 和 `/api/health` 适配，固定样本只接管 DNS 与网络传输。每个场景首次抓取前的 `checkedAt` 为 `null`，调用后记录下表的原始 UTC 字段。失败时均保留搜索摘要中的企业及来源。
- 独立复核还发现，抓取器自身定时器在已收到响应头后触发时，正文流只报普通断流。现在保留超时来源，区分真实超时和普通断流。超过重定向上限时同时保留 HTTP 状态和固定的超限原因。
- 成功贸易 API 调用复用响应元数据上报最近成功响应的状态码。HTTP 201 样本实际返回 `tradeData.capabilityState=ready`、`httpStatus=201`。

| 固定网页响应 | `capabilityState` | `httpStatus` | `checkedAt` |
| --- | --- | --- | --- |
| 429 HTML | `rate_limited` | `429` | `2026-12-02T01:14:28.541Z` |
| 429 JSON | `rate_limited` | `429` | `2026-12-02T01:14:28.749Z` |
| 408 JSON | `timeout` | `408` | `2026-12-02T01:14:29.016Z` |
| 504 JSON | `timeout` | `504` | `2026-12-02T01:14:29.224Z` |
| 200 JSON | `error` | `200` | `2026-12-02T01:14:29.459Z` |
| 200 响应头声明超限 | `error` | `200` | `2026-12-02T01:14:29.760Z` |
| 200 流式正文超限 | `error` | `200` | `2026-12-02T01:14:30.061Z` |
| 连接超时，未收到响应 | `timeout` | `null` | `2026-12-02T01:14:30.310Z` |
| 200 正文超时 | `timeout` | `200` | `2026-12-02T01:14:30.547Z` |
| 200 正文普通断流 | `error` | `200` | `2026-12-02T01:14:30.784Z` |
| 429 正文超时 | `rate_limited` | `429` | `2026-12-02T01:14:31.023Z` |
| 302 重定向超限 | `error` | `302` | `2026-12-02T01:14:31.277Z` |

| 本轮实际验证 | 退出码与结果 |
| --- | --- |
| `node --test --test-name-pattern='^(model fallback\|page fetch:\|trade API success)' test/runtime/capability-state.test.mjs` | 初始 12 项修复前退出 `1`，4 项通过、8 项失败。初修后 12 项通过。独立复核追加 4 项，修复前退出 `1`，2 项通过、2 项失败。最终合跑退出 `0`，16 项全部通过。 |
| `node test/lead-discovery/page-fetcher-security.test.mjs` | 退出 `0`。 |
| `npm run test:runtime` | 退出 `0`，42 项通过。 |
| `npm ci --offline --no-audit --no-fund`，`npm test` | 在干净源码快照中使用 Node.js `24.14.0` 和 npm `11.9.0`，两条命令均退出 `0`。21 个 Lead Discovery 单元脚本、5 个原有集成或回归入口、42 个运行时场景全部通过。 |
| Node.js `18.0.0` 执行 `node test/runtime/capability-state.test.mjs` | 退出 `0`，42 项通过。 |
| `node --input-type=module -` 的临时本机 HTTP 响应流 | 退出 `0`，响应头为 200、正文停止发送时，实际 `HttpPageFetcher` 保留 `status=200` 和 `code=ETIMEDOUT`。 |

本轮修正了 README 中的潜客补全、联系渠道核验和市场报告说明。Chromium 沿用前一轮记录，本轮未重跑。真实联网、部署和人工业务验收仍待完成，M1.1 仍为下一独立任务。

## 复核点与交接

- `test/runtime/capability-state.test.mjs` 与本地提交可复核状态契约，正常入口为 `npm start` 与 `npm test`。
- 建议下一独立任务为 M1.1。将实际检索证据和结果统一投影为 `toDiscoveryView(run)`，保留 run、企业、lead 的标识，来源和时间、全部联系方式以及缺口。当前页面以 `data-prospect-index` 连接列表和详情，扁平视图只展示首个邮箱或 WhatsApp 等部分渠道，缺少完整、可供业务判断的证据视图。
- 给 M1.2 留下最小复现。`node test/lead-discovery/search-acquisition.test.mjs` 包含 `alpha.example/products` 与 `www.alpha.example/about` 两条不同页面。当前预期按域名收为一个待抓取结果，同时保留两个搜索来源。各页面不会独立抓取。该路径可在其独立模块内复查。
- `README.md` 与当前潜客详情和市场调研接口一致，明确联系渠道需要核验、资料不足时报告为 `unavailable`。

本轮交付止于 M0，等待审查。
