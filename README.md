# Recon AI · 外贸增长工作台

一个面向外贸选品与跨境增长的 AI agent 原型，包含：

- 客户挖掘：按品类、目标市场、ICP 描述生成并排序潜在客户
- AI 搜索第一步：先生成英文主关键词、长尾词、采购意图词和候选 HS 编码，再进入客户挖掘
- Lead Discovery Pipeline：产品语义 → 全球 HS6 → 国家税则候选 → 本地语言 Query Matrix → Search/Data Provider → 企业提取 → 去重 → 可解释评分 → 人工审核
- 潜客详情展示已取得的企业资料、证据和公开联系渠道，并可进入企业研究和客户开发。
- 「市场调研」支持有来源的市场报告、逐值引文、数字口径、贸易统计及历史回读。
- 客户开发支持策略和英文草稿，用户可以编辑并复制邮件。固定样本与真实业务结果各有明确标识。
- 自定义 Profile：支持注册、登录、会话保持、修改姓名/职位/头像颜色和退出登录
- 三个工作流页面：总览、客户挖掘、智能调研
- 无模型密钥时使用本地规则。配置 `OPENAI_API_KEY` 后可尝试远程模型，调用失败时回退到本地规则。

## 黑客松 Demo 快速启动

需要 Node.js 18 或更新版本，发布候选使用 Node.js 24.14.0 验证。赛前安装依赖，现场使用已有检出启动。

```bash
npm ci --no-audit --no-fund
npm run start:demo
```

打开终端打印的 `Fixture demo` 链接，或在总览点击「进入示例工作流」。可以从沙特不锈钢厨房水槽报告出发，查看合成贸易统计、查看六家虚构企业、打开两份示例档案，并生成、编辑及复制示例英文邮件。邮件界面显示「固定样本演示」。

依赖已安装时可断网运行，无需 API 密钥。同一服务进程中刷新页面可恢复已保存的演示进度。服务中断时运行 `npm run start:demo` 并打开新打印的报告链接。若本地 npm 缓存已备齐，可用 `npm ci --offline --no-audit --no-fund` 恢复依赖。默认端口被占用时，PowerShell 中可先运行 `$env:PORT = '0'`，再按终端打印的回环地址打开。

公开演示、录屏及截图使用固定样本入口并保留标识。部分真实沙特贸易统计仅供本机内部研究。真实获客、企业档案和 AI 客户开发的业务验收仍待完成，真实资料不进入公开演示。 [三分钟演示指南](docs/recon-hackathon-demo-guide.md) · [封版验收](docs/recon-hackathon-rc.md)

## 启动

需要 Node.js 18+：

```bash
npm start
```

打开 http://localhost:3000。

接入 OpenAI 或兼容 Responses API 的模型网关：

```powershell
$env:OPENAI_API_KEY = "sk-xxxx"
$env:OPENAI_BASE_URL = "https://api.openai.com"
$env:OPENAI_MODEL = "gpt-5.5"
$env:OPENAI_REASONING_EFFORT = "xhigh"
npm start
```

后端优先调用 `${OPENAI_BASE_URL}/v1/responses`；若网关仅支持旧接口，会自动尝试 `/v1/chat/completions`。API 密钥不会被发送到浏览器，也不要把密钥提交到项目文件中。

## 接口

`GET /api/health`

`POST /api/keyword-plan`

`POST /api/lead-discovery`

```json
{
  "product": {
    "name": "不锈钢厨房水槽",
    "description": "用于厨房洗涤的单槽不锈钢水槽"
  },
  "country": "VN",
  "hsCode": "732410",
  "targetCompanyTypes": ["importer", "distributor"]
}
```

## Lead Discovery 数据链路

### HS 分类与证据

HS 处理保持三个独立层次：

```text
Product concept
  -> Global HS classification (HS6 candidates)
  -> Country HS resolution (country tariff candidates)
  -> HS Evidence (source, type, timestamp, confidence)
```

Global classifier 返回可解释的多个 HS6 候选，每个候选都必须有 `confidence` 和 `reason`。Country resolver 通过 `HsRepository` 查询国家数据，并始终把 `globalHs6` 与 `countryHsCode` 分开；找不到国家级代码时返回 `unresolved`，不会随便选择 HS8，Web Search 仍可继续但需要人工复核。

当前 Vietnam (`VN`) 只带有仓库内已有的 `seed_reference` fixture：`732410` → `73241010`。该数据集明确标记为不完整、非官方税则库，正式报关前必须使用目的国的实际税则来源复核。证据类型包括 `tariff_database`、`country_mapping`、`product_description`、`llm` 和 `manual`；没有来源的候选不会被标记为官方 HS。

### Trade Intelligence Layer

贸易数据从已解析的 HS 候选、产品关键词、国家和日期范围组成查询，经过 Provider Registry 和 Provider 执行，再按以下顺序处理：

```text
Provider response
  -> raw record normalization
  -> importer aggregation and record deduplication
  -> company adapter
  -> trade evidence
  -> lead scoring
```

支持的 Provider 类型：

| 类型 | 用途 | 信任边界 |
| --- | --- | --- |
| `mock` | 单元测试和本地演示 fixture | 不会被当作真实进口活动，也不会凭空赋予 importer 角色 |
| `csv` | 本地 CSV 导入或离线参考数据 | 只有 CSV 行提供的字段会进入聚合结果 |
| `api` | 外部贸易数据服务 | 需要 HTTPS、API key 和符合接口的 JSON；真实来源的可靠性由 Provider 配置 |
| `legacy` | 兼容旧的 `findImporters()` Provider | 只用于迁移旧集成，建议改为 `searchImporters()` |

当前仓库没有接入 Volza、Panjiva 或其他真实商业贸易数据库。`ApiTradeDataProvider` 的默认 mapper 只读取通用的 `results`/`nextPage`/`total` 字段；接入具体第三方时，应在 Provider 初始化时注入该数据源专用的 `responseMapper`，不要把第三方字段解析写进通用 runner。

服务器通过环境变量启用 API Provider：

```powershell
$env:TRADE_DATA_PROVIDER = "api"
$env:TRADE_DATA_API_NAME = "your-provider-name"
$env:TRADE_DATA_ENDPOINT = "https://data.example.com/importers"
$env:TRADE_DATA_API_KEY = "your-trade-data-key"
$env:TRADE_DATA_TIMEOUT_MS = "15000"
$env:TRADE_DATA_RETRY = "1"
$env:TRADE_DATA_MAX_RESPONSE_BYTES = "2097152"
$env:TRADE_DATA_MAX_PAGES = "1"
npm start
```

`TRADE_DATA_ENDPOINT` 必须是 HTTPS 公网端点。Provider 内置超时、有限重试、响应大小限制、重定向限制和私网地址阻断；不要通过环境变量或提交的代码写入真实 API key。Mock/CSV Provider 应在应用装配或测试中显式注册，当前服务器不会自动把本地文件当成真实贸易来源。

`tradeData.status` 的含义如下：

- `success`：至少一个 API/CSV Provider 成功执行；即使没有匹配行，也不会把结果伪造成有数据。
- `mock`：只有 Mock Provider 返回结果，供测试或演示使用。
- `legacy`：只有旧 `findImporters()` Provider 返回结果。
- `unavailable`：未配置 Provider、Provider 未配置凭证、全部 Provider 失败或没有可用结果；`reason` 和 `warnings` 会保留原因。

Lead 上的 `tradeData.status` 会进一步标记 `confirmed`、`unknown`、`mock`、`legacy` 或 `unavailable`。`shipmentCount`、`supplierCount`、`totalValue` 等字段在没有可靠来源时保持 `null`，不会把“未知”写成零。每条贸易记录都可关联 `trade evidence`，包含 Provider、来源记录 ID、来源 URL、抓取时间和可靠性；聚合时会去重，并避免 Mock 数据污染真实来源的统计。

首批国家配置为 `VN`、`US`、`SA`、`MX`，覆盖越南语、英语、阿拉伯语和西班牙语。增加其他国家时，只需在 `src/lead-discovery/countries/` 增加配置；核心 Pipeline 不包含国家判断。

配置 `SERPAPI_API_KEY` 后可发起外部搜索。是否可用以实际调用为准，固定样本测试验证代码行为。没有搜索 Provider 时，接口仍会返回产品词汇、HS 候选和 Query Matrix。运行结果保存到 `data/lead-discovery/runs/`。

潜客页的结果摘要显示所属产品、目标国家、时间和运行 ID。展开「检索记录」可查看已保存的搜索计划、执行结果和实际用量。执行期间可以改条件后主动提交，新一次检索有可用企业或明确返回零家时整体替换当前结果。请求失败或不可用时保留已有可用结果，并单独显示新尝试的状态。

登录后可在 HS 候选或企业详情中保存三态审核和备注。HS 人工确认仍需按目的国税则复核，Lead 人工通过保留原机器资格和评分。审核保存后读取服务端状态。回读暂未完成或提交结果未确认时，使用「重新读取结果」查询当前状态。

浏览器只保留最近采用的已保存运行 ID。刷新时通过原站点读取该运行，恢复其结果、来源及审核。未返回 ID 的在途检索需要用户重新发起。运行历史、跨设备同步和多用户数据隔离留待后续实现。

如果本机使用 Clash、Mihomo 等代理的 TUN/Fake-IP 模式，公网域名可能被解析到 `198.18.0.0/15`。默认安全策略会拦截该保留地址段；确认这是本机代理产生的 Fake-IP 后，可显式开启兼容模式：

```powershell
$env:SERPAPI_API_KEY = "your-serpapi-key"
$env:LEAD_DISCOVERY_ALLOW_TUN_FAKE_IP = "1"
npm start
```

该开关只放行 `198.18.0.0/15`，不会放行 `127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12` 或 `192.168.0.0/16` 等普通私网地址。不要在非 TUN/Fake-IP 环境中启用。

潜客召回会混合精确产品词、宽泛行业词、相邻客户角色、目标国家域名和 HS 查询。候选不会因官网验证不完整而直接消失，而是分为 `verified`、`probable`、`exploratory` 三层。系统还会把已发现企业保存到本地企业索引，后续相似产品搜索可直接复用：

```powershell
$env:LEAD_DISCOVERY_COMPANY_INDEX_FILE = "C:\data\recon-company-index.json" # 可选
```

未配置时默认保存在 `data/lead-discovery/company-index.json`。

```json
{
  "product": "折叠收纳箱",
  "market": "美国"
}
```

返回的 HS 编码是基于产品描述的候选分类，正式报关前仍需按材质、功能、用途和目的国税则复核。

```json
{
  "product": "宠物旅行水杯",
  "market": "美国",
  "audience": "正在扩张的中型宠物品牌"
}
```

`POST /api/research`

```json
{
  "topic": "家居收纳 / 清洁小工具",
  "market": "德国",
  "horizon": "未来 90 天"
}
```

旧 API 调用方可继续使用 `/api/research`，由该接口的状态和原因字段说明资料缺口。

### 市场调研页

在「市场调研」填写产品、目标国家和可选关注窗口，然后选择「生成市场简报」。可试用越南 `VN` 或沙特阿拉伯 `SA` 的输入示例。报告保留状态、独立来源数、全部逐值引文和来源统计期。展开「文档与原始归属」可查看发布机构和已确认的原始来源。关注窗口和来源统计期分别展示。

「重新采集此报告」使用本次报告保存的输入。服务返回的有效 `unavailable` 也会成为本次报告。网络或 HTTP 失败时，页面保留已显示报告并标记本次用量未确认。「查看上一版」沿报告的前驱逐版读取，「返回本次报告」按本次 ID 读取。刷新页面后进入市场调研，会从当前浏览器会话恢复本次报告。历史回读、恢复和重新读取均为只读操作。

### 有来源的市场简报 API

向 `POST /api/market-research` 发送 JSON。例如在服务端启动后提交以下输入。

```json
{
  "product": "不锈钢厨房水槽",
  "country": "VN",
  "horizon": "未来 90 天",
  "refresh": false
}
```

`country` 接受当前国家配置的代码、名称或别名。`horizon` 可省略，默认「当前公开资料」，它是用户关注窗口。合法但尚未配置的国家会得到一份包含 `MARKET_UNSUPPORTED` 的 `unavailable` 报告。

POST 返回 `{ok, report, fromCache, requestUsage}`。`GET /api/market-research/:reportId` 返回 `{ok, report}`。报告包含逐条事实、原文引用、数字口径、采集执行记录与待核查事项。`complete` 要求至少两个有独立归属的相关正文来源，且计划采集无实质缺口。观察有限时返回 `partial`，零可用观察时返回 `unavailable`。

响应使用 `Cache-Control: no-store`。服务按产品、国家、窗口、来源模式和配方缓存版本。普通 POST 回读最新版本，本次用量为零。显式 `refresh: true` 生成一个只使用本次证据的新版本，原版本仍可按 ID 读取。重新采集返回 HTTP 200 且报告为 `unavailable` 时，该报告成为系列的新快照。文件保存在 `MARKET_RESEARCH_DATA_DIR` 指定目录，默认 `data/market-research/reports/<origin>/<inputHash>/<reportId>.json`。

配置 `SERPAPI_API_KEY` 启用搜索，可选的 `OPENAI_API_KEY` 用于综合已取得的原文。默认每份报告最多发 6 次搜索、12 次页面请求（计入重定向）和 2 次模型 HTTP 请求，主动期限为 180 秒。每客户端 60 秒最多新建 10 份报告，缓存和 GET 不占限流。环境变量和固定样本验收见 M3.1 交接。 [M3.1 交接](docs/recon-m3-1-handoff.md)

`npm run test:market-research` 执行市场模块固定样本，`npm run test:market-report-ui` 验证前端投影与请求状态，`npm run test:runtime` 包含本机 HTTP 闭环。`npm run test:market-report-browser` 使用 Playwright 和 Chromium 验证实际本机页面，可通过 `RECON_PLAYWRIGHT_MODULE` 和 `RECON_CHROMIUM_PATH` 指定本地模块及浏览器。真实 Provider 和人工业务验收待单独执行。 [M3.2 交接](docs/recon-m3-2-handoff.md)

真实潜客数量由 Search / Trade Data Provider 返回结果与资格过滤决定。虚构企业仅由独立的固定样本演示环境提供。

潜客详情只展示本次已获得的联系渠道，缺失字段显示为待补充。网页上发现的邮箱、电话号码或账号仍需核验可达性及归属。

账户数据保存在本地 `data/users.json`，密码使用 `scrypt` 加盐哈希，浏览器会话使用 HttpOnly Cookie。该数据文件已加入 `.gitignore`，不会被提交到版本库。

### M3.3 受控市场验收

预检只读本地 Git 和现有配置，在专用的仓库外目录写入计划和收据。省略模式时执行预检。工具使用当前环境及工作树根目录的 `.env`，遵循 dotenv 的环境变量优先级。在隔离工作树中，可通过 `DOTENV_CONFIG_PATH` 指向本机已有配置文件。预检只确认配置存在及格式，Provider 认证与可用性仍待真实运行验证。查看计划中的 ID、规范路径及有效额度。

```text
npm run acceptance:market-live -- --prepare --output "<仓库外绝对路径>"
npm run acceptance:market-live -- --live --run-id "<预检 ID>" --output "<同一路径>" --browser
npm run acceptance:market-live -- --verify-only --run-id "<预检 ID>" --output "<同一路径>" --browser
```

第二条命令需先取得用户对该 ID、路径和预算的明确授权。产品固定为不锈钢厨房水槽，窗口固定为当前公开资料。三个研究依次为 VN 普通、SA 普通、VN 刷新。搜索、页面和应用模型尝试三次研究合计上限分别为 18、36、6，配置中的合法较低上限生效。费用保持未知。每个研究在发送前持久占用名额，断线或失败后仍保留该名额。工具按报告执行记录识别 Provider 鉴权、配额、业务错误和持续不可达。断线先查落盘。已经开始的计划只允许继续回读核验，新的采集运行需要新的授权。

回读在正式子进程退出后使用同目录零额度服务。核对精确 GET、零用量缓存、重启 GET 以及历史文件字节。缓存意外 miss 记为失败，并留存新增文件。可选的 Chromium 只读核查读取同批报告，使用 1440px 和 390px，支持 `RECON_PLAYWRIGHT_MODULE` 和 `RECON_CHROMIUM_PATH`。浏览器阻断外部请求和写入。正式服务器沿用本机绑定方式，工具从 `127.0.0.1` 直接访问专用端口。

仓库外保留 `acceptance-plan.json`、`acceptance-receipt.json`、报告、日志、截图及来源审核索引。依据索引核查最新各国报告的来源归属、关键解释和逐值引文。用户确认仍为 `pending`。退出码 0 对应 `prepared` 或 `verified`，2 表示配置阻断或停止，1 表示命令或完整性核验失败。业务状态、来源审核和演示资格查看独立记录。`npm run test:market-live-tool` 及默认 `npm test` 只运行离线与回环对照。 [M3.3 验收记录](docs/recon-m3-3-acceptance.md)


## 单企业研究档案

在“潜客挖掘”的结果中打开企业详情。宽屏使用右栏，较窄屏幕使用抽屉。点击“研究这家公司”可生成或取得档案。已有档案时可直接查看已保存版本，“按当前结果获取”会使用当前发现快照，“重新采集”会生成新版本。用“查看上一版”和“返回已知新版”在可读版本间切换。刷新页面后可从同一浏览器保存的指针回读上次采用的档案。

档案中的生成时间、人工审核快照和逐值来源随版本保留。当前人工审核仍在发现结果中处理。资料完整性、国家和商品匹配分别显示。真实 Provider 验收和人工业务核查留待后续。

可运行 `npm run test:company-dossier` 验证投影和控制器，`npm run test:company-dossier-browser` 使用本机固定样本验证三种视口和持久化流程。浏览器入口与发现回归共用 `RECON_PLAYWRIGHT_MODULE`、`RECON_CHROMIUM_PATH`。档案浏览器截图输出到临时目录，也可用 `RECON_DOSSIER_SCREENSHOTS` 指定目录。

## 单企业档案 API

使用已保存发现运行的 `runId` 和 `companyId` 调用 `POST /api/company-research`。可选布尔字段 `refresh` 默认为 `false`。

```json
{ "runId": "<run ID>", "companyId": "<company ID>", "refresh": false }
```

成功为 HTTP 200，返回 `{ok: true, dossier}`。随后可用 `GET /api/company-research/:dossierId` 回读某个已保存版本。普通 POST 对相同的服务端输入快照复用档案。`refresh: true` 有独立采集额度，保存后获得新的 ID 和版本号。研究只读取原发现运行及其中的审核快照。

档案保留逐值事实、公开联系观察、证据 ID 和原始时间，以及产品与国家关系和采集缺口。`resultStatus` 可为 `complete`、`partial`、`empty` 或 `unavailable`。`observed` 表示公开资料曾显示该联系渠道，其可达性待核验。POST 对无效输入、缺少主体及损坏的来源引用分别返回 400、404 和 409。存储错误返回 500。

默认目录为 `data/company-research/dossiers`，可在服务端设置 `COMPANY_RESEARCH_DATA_DIR`。每阶段最多 3 次搜索、6 次页面 HTTP 请求、60 秒主动运行，并发上限为总计 3、同主机 1。可用 `COMPANY_RESEARCH_MAX_SEARCH_CALLS`、`COMPANY_RESEARCH_MAX_PAGE_REQUESTS`、`COMPANY_RESEARCH_ACTIVE_TIMEOUT_MS`、`COMPANY_RESEARCH_PAGE_CONCURRENCY` 和 `COMPANY_RESEARCH_PER_HOST_CONCURRENCY` 下调。`COMPANY_RESEARCH_RATE_LIMIT` 默认每个来源地址每分钟 10 次 POST。档案服务适用于现有受控单实例。

固定样本回归可执行 `npm run test:company-research`。`node test/runtime/company-research.test.mjs` 运行本机 HTTP、存储和重启验收。

## 受控小批量企业研究

在同一次发现结果中勾选线索，点击“批量企业研究”查看完整名单、服务器排除项、最大容量和额度缺口。筛选隐藏的勾选仍在名单中。同一企业的多条线索合用一份额度，人工拒绝的线索会标明排除。确认名单后点击“启动 N 家企业研究”。额度不足时调整选择后重新预检。

浏览器每次请求一家公司。批次展示已处理数量、实际请求数、跳过和失败原因，以及每家已保存的档案版本。只有点击“查看档案”才读取该版本并打开企业详情。跨运行的入口会明确提示要打开本批发现结果。离开有未保存编辑的审核表单前可选择留下或明确放弃。

点击“停止本批”会跳过未开始项并取消正在采集的本批请求，已取得且确认归属的资料可继续保存。刷新页面只回读最近批次。服务重启后首次回读会终结遗留批次并尽可能按精确关联找回已保存的产物。响应不确定时可回读或停止。只有原页面遇到启动前 429 才能手动继续同一批的未开始项。其他情况下可为未完成企业重新选择并预检。

默认每批最多 5 家，预留总上限为 15 次搜索、30 次页面 HTTP 请求和 300000 毫秒主动采集时间。每家固定预留其有效单企额度，常规缓存命中记为本次零采集。主动采集期限含网络，端到端等待与收尾另计。请求次数用于额度记账，金额需查 Provider 账单。

| 服务端环境变量 | 默认上限或目录 |
| --- | --- |
| `COMPANY_RESEARCH_BATCH_MAX_COMPANIES` | 5 |
| `COMPANY_RESEARCH_BATCH_MAX_SEARCH_CALLS` | 15 |
| `COMPANY_RESEARCH_BATCH_MAX_PAGE_REQUESTS` | 30 |
| `COMPANY_RESEARCH_BATCH_ACTIVE_TIMEOUT_MS` | 300000 |
| `COMPANY_RESEARCH_BATCH_DATA_DIR` | `data/company-research/batches`，按 `fixture` 和 `live` 分目录 |

批次配置可下调。每家执行仍遵守现有单企资源上限、同范围锁及来源检查。批次适用于单进程服务，额度仅约束本批次。

| HTTP | 行为 |
| --- | --- |
| `POST /api/company-research-batches/preview` | 读取 `{targets: [{runId, companyId, leadId}]}`，返回 `{ok, preview}` |
| `POST /api/company-research-batches` | 提交 `{batchId, targets, quoteHash}`，首次创建返回 201，同请求重放返回 200 |
| `POST /api/company-research-batches/:batchId/items/:itemId/run` | 执行当前唯一可运行的行，返回 `{ok, batch, item}`。终结行重放回读原收据 |
| `GET /api/company-research-batches/:batchId` | 回读 `{ok, batch}` |
| `POST /api/company-research-batches/:batchId/stop` | 持久化停止意图并返回 `{ok, batch}` |

预检、创建、查询和停止均为零新增采集。批次使用普通档案获取语义，批量强制刷新不受支持。固定样本验收入口为 `npm run test:company-research-batch`、`npm run test:runtime` 和 `npm run test:company-research-batch-browser`。Chromium 使用同一组浏览器环境变量，截图可通过 `RECON_BATCH_SCREENSHOTS` 指定目录。
