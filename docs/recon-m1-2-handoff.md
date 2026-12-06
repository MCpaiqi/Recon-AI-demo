# Recon-AI M1.2 交接

## 基线与范围

本轮从已审查的 `8dd5668dac976b922fe3268a665c39ef102ce774` 建立本地 `codex/recon-m1-2`。隔离工作树起始干净。原工作区仍在 `codex/recon-m0`，保留 `.gitignore` 的未暂存修改和 `docx/` 原文件。本交接随本轮唯一提交进入最终 HEAD，提交标题为 `Implement Recon AI M1.2 identity and request scope`。

## 文档、补全与企业标识

- `documentKey` 接受有效 HTTP(S) URL，移除片段并保留有意义的查询、路径、路径大小写、末尾斜杠、协议及子域。原始命中的安全 URL、标题、摘要、查询、Provider 和时间各自保留。初搜和补全共用本次运行内的抓取结果，成功重定向可复用实际取得的最终文档。`run.searchObservations` 连接查询上下文与独立的搜索证据 ID。
- 补全查询可合并相同文本，并携带全部 `candidateRefs`。每个目标都独立与取得的页面主体匹配。`expectedCompanyName` 只作查询线索。Alpha 查询返回或跳转到 Beta 时，保留实际 Beta 文档和不归并原因。无可判归属的匹配同样保留诊断。路由引用只在本次执行中使用。
- `matchCompanyIdentity` 返回 `same`、`different` 或 `unknown`，附证据 ID 和原因。可归并依据包括同一可信组织标识、主体名与同一企业专属档案、主体名或明确别名与有依据的官网。不同组织标识或集团域上明确不同的组织档案阻止弱合并。同名同国、共用办公室、总机、企业邮箱后缀或集团域单独出现时，证据仍不足。归并判断针对原候选逐一检查，包括已有组里明确相反的证明。
- 新企业 ID 优先使用有证据的税号、登记号和组织标识，随后使用明确组织档案或官网与主体名。对尚未消歧的候选只使用可稳定辨别的文档及来源信息。检索顺序、随机证据 ID、目标市场及运输行 ID 不参与标识。已有 ID 只在有身份依据且唯一候选认领时复用。历史 run 的 GET 和 PATCH 原样使用保存的 ID。
- 企业索引保留新身份和贸易引用，避免共用旧 ID 覆盖独立主体。旧位置提示仅保留为索引兼容输入。live 运行在归并前排除纯 fixture 缓存主体，混合条目按可追溯的非 fixture 事实重新建立身份。先前查询的贸易汇总仍可追溯，本次得分只采用本次目标可归属的统计。

## 国家、商品与资格

| 维度 | 实现与对照 |
| --- | --- |
| 所在地、办事处与市场 | `country` 表示有归属的所在地。`officeCountry`、`serviceMarket`、`exportMarket`、`importerCountry` 分别记录不同角色。源写中国总部及出口越南时，所在地仍为中国，越南仅是出口市场。有效的越南经营办事处需有同一办事处的实际相关商品说明，才能使用 `office` 关系。各地销售不同商品的办公室与总部不会被拼成一个支持结论。`VN` 与 `Vietnam` 同角色等价，真正互相矛盾的国家声明保留两条来源。 |
| 网页主体与业务角色 | 规范事实从归属一致的页面内容或已有对应摘要提取。官网上明确归属他企的角色、联系方式和地址不能支持本企业的资格或评分。明确否认的业务、只在搜索上下文出现的商品词、仅在正文中提到目标国，均不足以取得对应结论。旧扁平联系方式继续可兼容读取，评分联系可用性采用规范 `observed` 的记录。 |
| 商品与 HS | 企业产品文字和源 HS 作为观察保留。足以支持具体商品的多语言描述可直接匹配，缺 HS 仍可成立。只有可追溯的可靠映射与来源中实际精确编码一致，并描述足够具体的商品范围时，才采用 HS 作为依据。候选编码相同或更宽的上位号均不会自动支持商品。文字与可靠映射互相矛盾时保留双方并标冲突。配件、只替换零件和材料明确不同的货品按其实际用途判断。 |
| 贸易统计 | 先判定每行的进口国和商品，再处理归并和统计。`tradeData.observations` 保留来源、行 ID、`reportedMetrics` 及排除原因。匹配但无法拆分的混合商品汇总为 `unallocated`，公司级数值保留，目标指标为未知。可核查的商品分项只计算本次范围内的部分。进口国未知的水槽行与越南袜子行不能共同支撑一个越南水槽进口商资格。 |
| `verified` 和人工审核 | `scopeAssessment` 在补全与归并后按本次请求计算。企业身份、目标国家关系、商品范围和同一主体的业务角色均有支持时，才可进入 `verified`。高分、目录类型或已有交易记录单独出现时，候选仍可能留在 `probable` 或 `exploratory`。`reviewStatus` 独立且保存后稳定。mock 样本可回查，但不补足真实资格或活动；隔离 fixture 的真阳性仍可验证。 |

`scoreLead` 的公式和分项沿用。以前因候选 HS 同号得到的分数现在要求有范围依据。确认的国家关系、商品及已观察联系才进入对应分项，所以分数与候选数量可因新证据条件而变化。旧测试中的名称去掉国家字样即合并、同域即去重以及仅凭 HS 同号加分，都已替换为对应的负例或补足主体依据的正例。

## 保存、接口和详情

公司和 Lead 都保存 `scopeAssessment`，公司另保存 `identityProfile`。支持或冲突判断的引用必须存在于实际证据集合和所属候选中。POST、JSON、GET 和已有审核 PATCH 保留 `{ok, run}`、既有 HS/Trade 引用、状态与原始时间。详情以公司和 Lead ID 关联，展示所在地、国家关系、商品结论及其来源，并独立显示人工审核。旧结果沿用原历史分层和人工状态，新范围维度显示待核验。页面打开详情时使用已取得的资料。

### 实际 API 摘录

以下为最终回归中 POST 回传并经后续验证的实际固定样本，省略其余引用和字段。国家与商品证据 ID 均可在同一个 run 的 `evidenceRecords` 解析。

```json
{
  "origin": "fixture",
  "runId": "3286f52a-a34e-47b1-99ce-84142540ab80",
  "companies": [
    {
      "id": "company_87e9a0eb87043fc64f03577c",
      "name": "Alpha Sink Supply Ltd",
      "profile": "https://directory.example/company-a#organization",
      "country": "China",
      "countryAssessment": {"status": "matched", "relation": "office", "evidenceIds": ["ev_0f9e627a-56ed-4ea6-973d-8229d990770e"]},
      "productAssessment": {"status": "matched", "evidenceIds": ["ev_b39cb703-2a5d-4ee4-a630-46f49f5762f1"]},
      "qualification": "verified"
    },
    {
      "id": "company_412610689cce4e79fd92ea16",
      "name": "Beta Export Supply Ltd",
      "profile": "https://directory.example/company-b#organization",
      "country": "China",
      "countryAssessment": {"status": "mismatched", "relation": null, "reasonCodes": ["COUNTRY_MARKET_ONLY"], "evidenceIds": ["ev_4bcafbe0-5154-4fce-b7d4-f3ec6036f07f"]},
      "productAssessment": {"status": "mismatched", "evidenceIds": ["ev_4f28693d-9e59-4708-a85b-8cda40416f0a"]},
      "qualification": "exploratory"
    }
  ]
}
```

Alpha 的越南关系来自有实际经营依据的办事处。Beta 的越南关系为出口，所在地事实仍是中国，袜子商品事实仍有来源。审核将 Alpha Lead 标为 `rejected` 后，公司 ID、Lead ID、原始证据和范围判断都保留。

```json
{
  "origin": "fixture",
  "targetShipments": 7,
  "observations": [
    {"sourceRecordId": "scope-sink", "product": "matched", "reportedCount": 7, "targetCounts": [7], "productEvidenceId": "ev_trade_4d876b12ddf0afc08ce39113c057a2de"},
    {"sourceRecordId": "scope-socks", "product": "mismatched", "reportedCount": 400, "targetCounts": [], "productEvidenceId": "ev_trade_aae6d9975b04d6e3c08faf8b46e89294"},
    {"sourceRecordId": "scope-needs-evidence", "country": "unknown", "product": "unknown", "reportedCount": 65, "targetCounts": []},
    {"sourceRecordId": "scope-mock-only", "provider": "fixture-mock", "metricScope": "excluded", "reportedCount": 999, "targetCounts": [], "productEvidenceId": "ev_trade_78c8cc42257c10faae53da430ac98702"}
  ],
  "unresolvedCompany": {"id": "company_fc69b23f01dec6c8f56ad232", "shipments": null, "eligibleForVerified": false},
  "sourceBackedHsExample": {"sourceRecordId": "scope-hs-only", "code": "73241010", "mappingSourceUrl": "https://tariff.fixture.invalid/73241010", "mappingRetrievedAt": null}
}
```

## 验证

| 检查 | 修复前与修复后记录 |
| --- | --- |
| `npm ci --offline --no-audit --no-fund` 与 `npm test` 基线 | Node.js 24.14.0、npm 11.9.0，均退出 0。22 个发现单元入口、5 个集成或回归入口、4 个证据用例、4 个投影用例及 44 个运行时用例通过。 |
| 采集、查询、补全定向测试 | 基线联跑新增及更新的 12 项用例，退出 1，2 项通过、10 项失败。仅 H1 的页面主体和同名目标歧义补充反例各先失败。最终查询 1 项、采集 5 项、补全 8 项均通过。 |
| 企业合并、资格、发现管线 | 基线定向脚本各退出 1，初版新增分别为 7、4、1 项失败。独立复核追加的集团域别名、历史 ID 争用、fixture 桥接、异企角色、办事处错配和同国别名均先红后绿。最终合并 9 项、资格 8 项、发现管线 3 项通过。 |
| 贸易、来源与投影 | 修复前贸易聚合有 3 项失败，贸易证据的首轮新增反例有 19 项失败。混合商品总量与配件的复核样本也先失败。最终贸易聚合 4 项、贸易证据 52 项通过，保留原贸易优先级与旧 ID 入口。初版投影新增 4 项均先失败，最终 9 项通过。 |
| `node --test --test-reporter=tap --test-name-pattern='^M1.2' test/runtime/capability-state.test.mjs` | 在基线源码快照覆盖新测试文件和固定响应，退出 1，三个真实 HTTP 用例全失败。实施版本退出 0，三个用例全通过。覆盖 JSON 文件、GET、认证审核 PATCH、投影、同域区别、行级贸易统计、mock、原始时间与只含来源 HS 的正例。 |
| 最终 `npm ci --offline --no-audit --no-fund` 与 `npm test` | 在新隔离源码快照中运行，Node.js 24.14.0、npm 11.9.0。两个命令均退出 0。22 个发现单元入口、5 个集成或回归入口、4 个共享证据用例、9 个投影用例、47 个运行时用例通过，保留原 44 个场景。 |
| Node.js 18.0.0 直接执行测试脚本 | 使用相同快照依次执行 `npm test` 对应的 30 个脚本，全部退出 0。贸易证据 52 项、共享证据 4 项、投影 9 项、运行时 47 项均通过。 |
| `npm run test:discovery-browser` | 真实 Chromium 退出 0。1440px 和 390px 各验证了同域双企业与 M1.1 控制样本，包括所在地、办事处、出口市场、商品原因、逐企业证据原时间、拒绝状态、全部联系渠道及两条贸易来源。两种视口均无横向溢出、脚本错误或 `/api/prospect-details` 请求。 |

默认沙箱禁止子进程访问回环，完整 HTTP 与 Chromium 实测在获准的隔离快照中执行。快照依赖仅来自本机 npm 缓存，固定样本拦截外部采集。

本轮没有使用真实模型、搜索或贸易凭证。真实 Provider、部署和人工业务验收仍待完成。共享索引在重复发现时遗漏样本贸易企业是已记录的 M1.3 问题，本轮仅处理身份字段与存储避免覆盖。交付为本地提交，停在 M1.2 等待审查。

## 精确变更清单

- `src/lead-discovery/acquisition/` 中调整 `company-enrichment-runner.js`、`importer-aggregator.js`、`importer-normalizer.js`、`providers/csv-trade-data-provider.js`、`search-runner.js`、`trade-data-runner.js`、`trade-importer-company-adapter.js`。
- `src/lead-discovery/company/` 中调整 `company-deduplicator.js`、`company-extractor.js`、`company-identity.js`、`company-qualifier.js`、`website-identity.js`，新增 `company-scope.js`、`country-scope.js` 和 `product-scope.js`。
- `src/lead-discovery/` 中调整 `engine.js`、`hs/country-hs-provider-runner.js`、`query/query-generator.js`、`storage/json-company-index.js` 和 `storage/json-lead-repository.js`。
- 前端调整 `public/app.js`、`public/discovery-model.js` 和 `public/styles.css`。
- `test/lead-discovery/` 中调整 `company-deduplication.test.mjs`、`company-enrichment.test.mjs`、`company-qualification.test.mjs`、`company-trade-merge.test.mjs`、`discovery-pipeline.test.mjs`、`hs-country-resolution.test.mjs`、`json-repository.test.mjs`、`query-generation.test.mjs`、`search-acquisition.test.mjs`、`trade-data-aggregation.test.mjs`、`trade-data-priority.test.mjs`、`trade-data-provider.test.mjs` 和 `trade-evidence.test.mjs`。
- 运行与页面测试调整 `test/runtime/capability-state.test.mjs`、`test/runtime/provider-fixture.mjs`、`test/frontend/discovery-model.test.mjs` 和 `test/frontend/discovery-browser-check.mjs`。
- 新增本交接 `docs/recon-m1-2-handoff.md`。

## M1.2 A–E 定向补修

本轮起点为 `codex/recon-m1-2` 的 `340fa9bdb5c0c7bc3d82893ea727e357d18ed75e`，与当时本地记录的远端分支一致。隔离工作树起初干净。原工作区的 `.gitignore` 未暂存修改及 `docx/` 原文件保留。本节记录增量提交对应的实现和验证。

| 项目 | 精确输入和基线结果 | 修复规则与结果 |
| --- | --- | --- |
| A　明确组织档案 | 目标是不锈钢厨房水槽、越南。`acmegroup.example/trading` 和 `/distribution` 的 `ProfilePage.mainEntity` 分别指向与本页 URL 完全相同的 `Organization.@id`，均无片段。两家都叫 Acme Ltd，`Organization.url` 都指向集团根页。Trading 位于越南、经营 `industrial goods`，Distribution 未写国家、经营 `stainless steel kitchen sinks`。基线凭同域同名合成一个 `verified` 主体和一条 Lead，混入两邮箱。 | 保存 `mainEntity` 等可追溯的页面主体声明和文档键。明确不同的同域档案在集团域名匹配前保持独立，ID 优先使用明确档案键。两个 URL 有无 `#company` 均得到各自的公司、Lead、邮箱及证据。Trading 国家匹配、商品待核验，Distribution 国家待核验、商品匹配。调换检索顺序后公司 ID 相同。真正共享组织标识的 products/contact 两页仍合为一家并保留两页观察。 |
| B　税号司法区 | Alpha LLC 和 Beta LLC 各用自己的站点和邮箱，国家分别写 `China` 与 `Vietnam`，税号均为 `12345678`。基线把完整国名样本都写入 `tax:12345678` 并合为一家，写成 `CN` 和 `VN` 时原本能分开。缺失或无效司法区、相互矛盾的司法区也复现了错误合并。 | 只从有归属的结构化地址规范化司法区，完整国名、代码及受支持的 `Viet Nam` 产生等价值。两国分别保留 `tax:cn:12345678` 与 `tax:vn:12345678`。缺失、无效或互相矛盾时保留原税号证据，匹配和 ID 使用其他依据。补全可在同一取得的官网独立确认姓名或别名后使用相符的未限定税号辅助路由，冲突依据仍会阻止串用。两国各自的公司、Lead 与联系独立，同一越南企业的完整国名、代码、别名仍汇合。历史保存的公司和 Lead ID 沿用原值。 |
| C　办事处和商品 | Alpha Supplies Ltd 总部在中国。正文为 `We are a distributor. Our Vietnam office sells chairs, and our China office distributes stainless steel kitchen sinks.`。基线将整句作为越南办事处经营水槽的支持并得到 `verified`，把并列处改为句号则原本能正确降为待核验。 | 并列处确实引入第二个明确地点主体时才分开判断。未能逐一归属的多地点声明保留地理事实，经营支持保留待核验。结构化办事处使用本分支的说明。两种文本句界及两分支结构化对照均得到目标国家 `unknown`，保留两个办事处、中国总部、椅子和水槽观察。越南办事处明确销售目标水槽时仍是 `verified`，总部仍为中国。 |
| D1　具体商品用途 | 沙特企业在官网仅声明 `We are a distributor of garden furniture.`。请求 `office furniture`，固定模型概念为 `furniture`、同义词为空。基线仅凭上位类别就得到 `matched` 和 `verified`。 | 比较使用请求中的具体商品和范围，较宽的类别词须有同一商品用途的上下文支持。`garden furniture` 原始观察仍在，商品待核验，资格为非 `verified`。`office furniture` 仍可匹配并通过资格检查。 |
| D2　材质归属和否定 | 使用 Harbour Supply Ltd 的越南贸易记录，来源提供 `harbour-review`、记录 ID、URL、100 次及 5,000 USD。`ceramic kitchen sinks with stainless steel drain covers`、`Kitchen sinks made of plastic, not stainless steel.`、`No stainless steel kitchen sinks are imported.` 在基线均得到商品匹配和 `verified`。 | 网页与贸易共用的比较器识别主体附带配件、主体材质和否定。三个反例保留原文、`productMention` 和报告总量，行商品为 `mismatched`，`targetMetrics` 为空，企业在只有该行时的目标量及金额为 `null`，不提升进口活跃度。`stainless steel kitchen sinks with drain covers` 仍匹配并计入 100 次和 5,000 USD。明确的进口商角色可独立保留，资格仍须本地目标商品活动。 |
| E　混合记录的总量 | 同一 Harbour Supply Ltd 记录列出 `Stainless steel kitchen sinks` 和 `Ceramic floor tiles`，来源仅报告 100 次及 5,000 USD。基线逗号形式的总量保留未分配，ASCII 句号、换行和 `。` 形式都错误计入目标。 | 保留来源换行等边界，检查整条记录与所有已声明商品的范围。四种写法均保留商品匹配，其他条件具备时企业仍可 `verified`。各行 `metricScope` 均为 `unallocated`，报告总量原样保留，`targetMetrics` 为空，单行的公司目标数量及金额为 `null`，进口活跃度评分项为 0。Provider 成功且无无效记录。单一目标原记录仍计 100 次及 5,000 USD，明确分项时只计目标 3 次及 150 USD。 |

### 补修后的实际 API 摘录

两条诊断来自隔离快照内真实的 `POST /api/lead-discovery`。外部采集使用固定样本，证据标记为 `fixture`。诊断摘取响应中的字段与证据索引。两条运行的磁盘 JSON 和 GET 均与 POST 返回一致。第一条运行对 Alpha Supplies Ltd 的 Lead 发出认证审核 PATCH，回读的 `reviewStatus` 为 `rejected`，企业、Lead ID、资格、联系和来源经投影核对一致。

```json
{
  "runId": "135073bd-aba4-4e4b-837c-55164d5278f2",
  "companies": [
    {"companyId":"company_4f8a1dc919e914b25a07d576","leadId":"e0abd428-9a8c-4000-b49f-86afbcb10099","companyName":"Acme Ltd","contact":"trading@acmegroup.example","sourceUrl":"https://acmegroup.example/trading","country":"Vietnam","countryStatus":"matched","productStatus":"unknown","qualificationTier":"exploratory","retrievedAt":"2026-12-02T06:02:22.070Z","evidenceIds":["ev_03233051-1117-4463-b28f-8565383495bc"]},
    {"companyId":"company_45815b246c65a922a8f1e990","leadId":"ee7e081f-465b-4a10-beb1-5d7f390067e5","companyName":"Acme Ltd","contact":"distribution@acmegroup.example","sourceUrl":"https://acmegroup.example/distribution","country":"","countryStatus":"unknown","productStatus":"matched","qualificationTier":"exploratory","retrievedAt":"2026-12-02T06:02:22.101Z","evidenceIds":["ev_277d95c3-02bc-4e5d-ac6e-31f8f00f12f5"]},
    {"companyId":"company_0437864d926634650f067104","leadId":"94eac987-672b-4213-bd11-a4807441842e","companyName":"Alpha LLC","contact":"sales@alpha.example","sourceUrl":"https://alpha.example/","country":"China","countryStatus":"mismatched","productStatus":"matched","qualificationTier":"exploratory","retrievedAt":"2026-12-02T06:02:22.104Z","evidenceIds":["ev_c477c310-6757-4c96-b874-414fa7b2c95c"]},
    {"companyId":"company_632aad442ee5c12ba4e2a7f8","leadId":"90cf26a7-6e87-47e6-acc8-06b41892ab3e","companyName":"Beta LLC","contact":"sales@beta.example","sourceUrl":"https://beta.example/","country":"Vietnam","countryStatus":"matched","productStatus":"matched","qualificationTier":"verified","retrievedAt":"2026-12-02T06:02:22.106Z","evidenceIds":["ev_20aada24-7153-4792-9479-d82ff0f0c8ed"]},
    {"companyId":"company_ffacb13d22df28e40e72224b","leadId":"f1753d9c-cf34-48cd-8fef-a26feccce56e","companyName":"Alpha Supplies Ltd","contact":"sales@alphasupplies.example","sourceUrl":"https://alphasupplies.example/products","country":"China","countryStatus":"unknown","productStatus":"matched","qualificationTier":"probable","retrievedAt":"2026-12-02T06:02:22.108Z","evidenceIds":["ev_7f23fd18-bc53-4ee1-bf18-922189d28fed"]}
  ]
}
```

贸易运行有三条排除行、四条未分配行和一条明确分项行。下列摘录保留配件、整件否定、换行及分项实例。各行的原始报告仍为 100 次和 5,000 USD，最终公司目标总量为 3 次和 150 USD。

```json
{
  "runId": "7a992e99-ef9a-4551-b3d7-b1898f52894f",
  "companyId": "company_96e1d86430f5a9d0ecd806e7",
  "leadId": "f6b52449-6474-4ea8-935e-9cb2dc55e924",
  "shipmentCount": 3,
  "totalValue": 150,
  "qualificationTier": "verified",
  "rows": [
    {"sourceRecordId":"accessory","sourceUrl":"https://trade.fixture.invalid/records/accessory","origin":"fixture","productStatus":"mismatched","metricScope":"excluded","reportedMetrics":{"shipmentCount":100,"totalValue":5000,"currency":"USD"},"reportedProducts":["ceramic kitchen sinks with stainless steel drain covers"],"targetMetrics":[],"evidenceId":"ev_trade_cc6b8302f1995c1796a36fa9cafc0696","retrievedAt":"2025-02-09T22:14:00+07:00"},
    {"sourceRecordId":"product-denied","sourceUrl":"https://trade.fixture.invalid/records/product-denied","origin":"fixture","productStatus":"mismatched","metricScope":"excluded","reportedMetrics":{"shipmentCount":100,"totalValue":5000,"currency":"USD"},"reportedProducts":["No stainless steel kitchen sinks are imported."],"targetMetrics":[],"evidenceId":"ev_trade_d3812ffd901efc7f143f0282e8a53c7a","retrievedAt":"2025-02-09T22:14:00+07:00"},
    {"sourceRecordId":"newline","sourceUrl":"https://trade.fixture.invalid/records/newline","origin":"fixture","productStatus":"matched","metricScope":"unallocated","reportedMetrics":{"shipmentCount":100,"totalValue":5000,"currency":"USD"},"reportedProducts":["Stainless steel kitchen sinks\nCeramic floor tiles"],"targetMetrics":[],"evidenceId":"ev_trade_e9b2392bb34ef483c1e15bd5f7359493","retrievedAt":"2025-02-09T22:14:00+07:00"},
    {"sourceRecordId":"allocated","sourceUrl":"https://trade.fixture.invalid/records/allocated","origin":"fixture","productStatus":"matched","metricScope":"target_product","reportedMetrics":{"shipmentCount":100,"totalValue":5000,"currency":"USD"},"reportedProducts":["Stainless steel kitchen sinks. Ceramic floor tiles.","Stainless steel kitchen sinks","Ceramic floor tiles"],"targetMetrics":[{"shipmentCount":3,"totalValue":150,"currency":"USD"}],"evidenceId":"ev_trade_c7cb7fab98280f48a428ad2144dd27d2","retrievedAt":"2025-02-09T22:14:00+07:00"}
  ]
}
```

### 补修验证

| 命令 | 实际结果 |
| --- | --- |
| `node --test --test-reporter=tap '--test-name-pattern=^(M1.2 [ABC]\|[DE][12]? )' test/lead-discovery/discovery-pipeline.test.mjs test/lead-discovery/company-qualification.test.mjs test/lead-discovery/trade-evidence.test.mjs` | 先在 `git archive 340fa9b` 的干净源码上覆盖三个测试文件，使用 Node.js 24.14.0 退出 1，24 项中 11 项通过、13 项按正确预期失败。修复后在最终干净快照重跑同一命令，退出 0，24 项原定向测试和 2 项相邻反例共 26 项通过。 |
| `node --test --test-reporter=tap test/lead-discovery/company-enrichment.test.mjs` | 退出 0，8 项通过。验证补全查询的目标引用、含别名的主体、冲突目标、错误跳转及逐来源联系分配。 |
| `node --test --test-reporter=tap '--test-name-pattern=^M1.2 (A–C\|D/E)' test/runtime/capability-state.test.mjs` | 退出 0，2 项通过。回环 HTTP 验证 POST、保存 JSON、GET、审核 PATCH、详情投影和原始证据时间。 |
| `npm ci --offline --no-audit --no-fund` 与 `npm test` | 同一干净快照上使用 Node.js 24.14.0、npm 11.9.0。两条命令均退出 0。22 个发现单元入口和 5 个集成或回归入口通过。含计数的脚本共通过 200 项，其中贸易证据 68 项、M1.1 企业证据 20 项、共享证据 4 项、详情投影 9 项、运行时 49 项。原 47 项运行时场景均通过。 |
| 使用 Node.js 18.0.0 直接执行 `npm test` 对应的 30 个脚本 | 同一快照的 30 个入口均退出 0，含计数的脚本同样为 200 项通过。 |
| `npm run test:discovery-browser` | Chrome 158.0.8127.37，退出 0。1440px、390px 均通过 M1.1 原始联系、历史与拒绝、两条贸易观察，以及 M1.2 同域双企业和办公地、市场、商品与逐公司来源验证。 |
| `node --check` 与 `git diff --check` | 13 个改动的 JavaScript 文件语法检查通过，Git 差异检查通过。 |

修复前在 D2 中，配件材质和塑料材质两行已无目标计量，但商品与资格仍误判。整件否定行还误计了 100 次及 5,000 USD。贸易证据套件增加了四项相邻对照，涵盖办公地点词顺带出现、`non-stainless`、完整商品不带配件和精确 HS 无法替未分配的其它商品分配总量。

依赖取自本机 npm 缓存。默认沙箱中的回环访问返回 `EACCES`，HTTP 与浏览器在获准的隔离快照执行。真实 Provider 和人工业务验收仍待完成。历史已保存 run 无需迁移，原交接记录的 M1.3 共享索引召回问题留待后续。

### 补修改动清单

- `src/lead-discovery/company/` 的 `company-extractor.js`、`company-identity.js`、`country-scope.js` 和 `product-scope.js`。关联实际档案与组织、限定税号、核对办事处和具体商品。
- `src/lead-discovery/acquisition/` 的 `company-enrichment-runner.js`、`importer-normalizer.js`、`trade-data-runner.js` 和 `trade-importer-company-adapter.js`。保留主体补全的证据归属、产品原文和进口商观察，检查贸易总量归属条件。
- `test/lead-discovery/` 的 `company-qualification.test.mjs`、`discovery-pipeline.test.mjs`、`trade-evidence.test.mjs`，以及 `test/runtime/` 的 `capability-state.test.mjs`、`provider-fixture.mjs`。覆盖 A–E 全链路反例、对照和 HTTP 回读。
- `docs/recon-m1-2-handoff.md`。追加补修规则、前后验证和实际 API 摘录。

## M1.2 R1–R4 收口补修

本轮从 `codex/recon-m1-2` 的 `9fbc0e5bef8aab9708f7035dea6d2def695983d4` 开始，任务工作树起初干净，原工作区的 `.gitignore` 未暂存修改和 `docx/` 原文件保留。本节随本轮的独立本地提交交付。

### R1　组织 URI 与文档键

Trading 和 Distribution 分别由 `/trading`、`/distribution` 的 `ProfilePage.mainEntity` 指向 `/organizations#trading`、`/organizations#distribution`。两页同名 Acme Ltd，官网均为集团根页，仅 Trading 声明越南和工业品，仅 Distribution 声明目标水槽。基线兼容逻辑移除组织片段，两页组织依据均成了 `/organizations`，实际合为一个 `verified` 公司及一条 Lead。把组织 URI 改为 `/organizations/trading` 和 `/organizations/distribution` 时，基线又因同域同名合出同样的错误资格。

取得页面的主体关联保留完整 `Organization.@id`，既用于区分明确的组织节点，也用于生成身份键。文档抓取仍用无片段的文档键。旧索引中的同页文档键可用相应的完整历史 URI 判断，新值保留原片段。带片段和带路径的两种样本均返回两家公司和两条 Lead。Trading 是国家 `matched`、商品 `unknown`，Distribution 是国家 `unknown`、商品 `matched`，各自为 `exploratory`，只引用本页的邮箱和证据。调换检索顺序，公司 ID 保持一致。原 A 的当前页面 URL 与 `#company` 写法、Alpine 两页共享 `/entities#company` 的正例均通过。集团补全页的未限定税号和集团邮箱仍无法一起分给两个明确不同的主体。

### R2　旧索引证据的办事处归属

在 `340fa9b` 的隔离源码中真实执行两次 `discover`，生成有疑义和有效的临时 `JsonCompanyIndex`。固定样本保留实际输出中的组织、关键事实、证据片段、ID 和原始时间。有疑义的旧 `officeOperatingCountry` 引用整句 `Our Vietnam office sells chairs, and our China office distributes stainless steel kitchen sinks.`。基线空索引为国家 `unknown`、资格 `probable`，复用该旧索引时 `reusedCompanyCount=1`，最终误回到 `matched / office / verified`。

最终范围判断以对应办事处为单位重新核对经营语句，只把同一地点主体的商品活动作为范围依据。旧观察仍在事实和证据记录里，中国总部、两地办事处、椅子及水槽均可追溯。复用同一旧索引后的新运行是 `unknown`、`relation=null` 和 `probable`。原片段保持 `2025-02-07T12:30:00Z`，从新国家判断的支持引用中排除。新鲜的明确越南水槽活动、有效历史索引及有疑义旧证据与新越南水槽活动并存的对照均为 `matched / office / verified`。结构化办事处继续使用自身分支的活动说明。已保存的历史结果仍按档案读取，认证审核只更新相应审核字段，保留当时的 `verified`、57 分、业务 ID 和原证据。

### R3　本体材质、附属特征和并列否定

固定 `Harbour Supply Ltd` 越南进口商，来源报告 100 次、5,000 USD，采集时间为 `2025-02-09T22:14:00+07:00`。商品判断辨别本体的明确材质和附件属性，非必要特征的缺失不否定整件商品。否定可作用于同一谓词下的并列商品，清晰的新语句会开启独立范围。

| 原描述 | `9fbc0e5` 实测 | 修复后实测 |
| --- | --- | --- |
| `Kitchen sinks made of stainless steel` | `matched / verified`，100 次、5,000 USD | `matched / verified`，100 次、5,000 USD |
| `Kitchen sinks with stainless steel bodies` | `unknown / exploratory`，`null / null` | `matched / verified`，100 次、5,000 USD |
| `Stainless steel kitchen sinks with no overflow hole` | `matched / verified`，100 次、5,000 USD | `matched / verified`，100 次、5,000 USD |
| `Stainless steel kitchen sinks (no overflow hole)` | `mismatched / exploratory`，`null / null` | `matched / verified`，100 次、5,000 USD |
| `We do not import cotton socks or stainless steel kitchen sinks.` | `matched / verified / unallocated`，目标数量和金额已为 `null` | `mismatched / exploratory / excluded`，目标数量和金额为 `null` |

原 D 的花园家具、陶瓷本体与不锈钢配件、塑料材质否定、完整不锈钢水槽及可靠来源 HS 对照保留。原 E 四种混合条目仍保留报告总量，目标总量待分配。明确的目标分项仍计 3 次、150 USD。JSON/API 往返保留原文、来源、Provider、源记录 ID、origin 和原始时间。

### R4　所在地别名

Alpha Supplies Ltd 的 `/products`、`/contact` 分别明确声明 `China` 和 `中国`，两页同时写出口越南。基线发现结果保存一家、所在地 `中国`，投影却显示未知。浏览器改用与后端相同的国家别名规则比较已有证据支持的所在地，展示来源中的实际值。固定样本显示 `中国`，详情保留 `China` 与 `中国` 两行的原始值及来源。越南仍为目标与出口市场，目标国家范围为 `mismatched`，原因 `COUNTRY_MARKET_ONLY`。ISO 与国名的对照继续通过，真实地址冲突及缺少自有证据的情况仍显示待核验。

### 收口补修的实际 API 摘录

下列为最终干净快照中的真实本机 HTTP POST 返回节选。外部来源由固定样本提供，证据 origin 为 `fixture`。四次 POST 都与磁盘 JSON 和 GET 一致。R2 对旧运行和新运行各发出认证审核 PATCH，两次均保留审核以外的 Lead 字段、企业、评分及原证据。R4 的所在地值来自该 POST 结果的实际投影。

```json
{
  "R1": {
    "runId": "6e84e80e-c2c8-479a-baaa-902e873168aa",
    "companies": [
      {"companyId":"company_e251d5c323dffe60d7765892","leadId":"5d3b7ec7-045b-42a6-b6e3-03ac674ea9e0","organizationUri":"https://acmegroup.example/organizations#trading","sourceUrl":"https://acmegroup.example/trading","contact":{"value":"trading@acmegroup.example","evidenceIds":["ev_8218cb9f-af5f-40a4-8774-5959704e1200"],"observedAt":"2026-12-02T06:50:56.255Z"},"country":"matched","product":"unknown","tier":"exploratory"},
      {"companyId":"company_c2474e70dbed9ebb81775b34","leadId":"180486f9-75fc-4f0c-b98d-0b065e7806cc","organizationUri":"https://acmegroup.example/organizations#distribution","sourceUrl":"https://acmegroup.example/distribution","contact":{"value":"distribution@acmegroup.example","evidenceIds":["ev_3f783b6e-9539-4256-afbf-390e0f7e5dc6"],"observedAt":"2026-12-02T06:50:56.288Z"},"country":"unknown","product":"matched","tier":"exploratory"}
    ]
  },
  "R2": {
    "runId": "b96ce215-7960-4ec9-b08d-5c9780ca644f",
    "companyId": "company_8785da7c05c8cb484251ed7e",
    "leadId": "8a5069d8-8ee1-4080-ac4c-937154296cf8",
    "reusedCompanyCount": 1,
    "headquarters": "China",
    "country": {"status":"unknown","relation":null,"reasonCodes":["COUNTRY_OFFICE_ACTIVITY_UNKNOWN"]},
    "qualificationTier": "probable",
    "oldEvidence": {"id":"ev_0396b138-50c4-4e7d-873f-0f63292748f5","sourceUrl":"https://alphasupplies.example/products","retrievedAt":"2025-02-07T12:30:00Z","origin":"fixture"},
    "historical": {"runId":"8a355295-513d-4736-9c9a-e329588cbd1b","leadId":"1ca8fe28-7b43-4d97-83bf-39722c17f2ca","country":"matched","qualificationTier":"verified","leadScore":57,"reviewStatus":"rejected"}
  },
  "R3": {
    "runId": "32d52f26-dcbb-4936-b621-356e82903097",
    "rows": [
      {"sourceRecordId":"body-material","description":"Kitchen sinks with stainless steel bodies","status":"matched","metricScope":"target_product","targetMetrics":[{"shipmentCount":100,"totalValue":5000,"currency":"USD"}],"provider":"configured-trade-data-api","evidenceId":"ev_trade_e13582a95c1eeac9732a8fff473c7bb9","retrievedAt":"2025-02-09T22:14:00+07:00"},
      {"sourceRecordId":"optional-feature","description":"Stainless steel kitchen sinks (no overflow hole)","status":"matched","metricScope":"target_product","targetMetrics":[{"shipmentCount":100,"totalValue":5000,"currency":"USD"}],"provider":"configured-trade-data-api","evidenceId":"ev_trade_6a51d33046888e5a244990cbfaf984bd","retrievedAt":"2025-02-09T22:14:00+07:00"},
      {"sourceRecordId":"coordinated-denial","description":"We do not import cotton socks or stainless steel kitchen sinks.","status":"mismatched","metricScope":"excluded","targetMetrics":[],"provider":"configured-trade-data-api","evidenceId":"ev_trade_94983583ad2af4c261a5debfa7627990","retrievedAt":"2025-02-09T22:14:00+07:00"}
    ]
  },
  "R4": {
    "runId": "594e96db-24c6-40bc-9715-c994f138d76e",
    "companyId": "company_89f9c3350a64a907300ca99a",
    "country": "中国",
    "targetCountry": "VN",
    "countryStatus": "mismatched",
    "locations": [{"value":"中国","sourceUrl":"https://alphasupplies.example/contact"},{"value":"China","sourceUrl":"https://alphasupplies.example/products"}]
  }
}
```

### 收口验证

| 命令或检查 | 实际结果 |
| --- | --- |
| `node --test --test-reporter=tap '--test-name-pattern=^(R[123] \|M1.2 R4 )' test/lead-discovery/discovery-pipeline.test.mjs test/lead-discovery/company-index-reuse.test.mjs test/lead-discovery/trade-evidence.test.mjs test/frontend/discovery-model.test.mjs` | 以 `git archive 9fbc0e5` 解开基线，只覆盖测试和固定样本，退出 1，22 项中 10 项通过、12 项按正确预期失败。最终干净快照使用同一命令退出 0，22 项通过。 |
| `node --test --test-reporter=tap '--test-name-pattern=^(R[123]\|D[12] \|E \|M1.2 [ABC])' test/lead-discovery/discovery-pipeline.test.mjs test/lead-discovery/company-index-reuse.test.mjs test/lead-discovery/company-qualification.test.mjs test/lead-discovery/trade-evidence.test.mjs` | 退出 0，47 项 R1–R3 和原 A–E 定向检查通过。 |
| `node --test --test-reporter=tap '--test-name-pattern=^M1.2 R[1-4]' test/runtime/capability-state.test.mjs` | 退出 0，4 项固定样本通过本机 POST、磁盘 JSON、GET 和 R2 审核 PATCH。 |
| `npm ci --offline --no-audit --no-fund` 与 `npm test` | Node.js 24.14.0、npm 11.9.0。同一干净源码快照使用锁文件从本机缓存装依赖，两条命令均退出 0。22 个发现单元入口和 5 个集成或回归入口通过。含计数的脚本共 227 项，含 82 项贸易证据、20 项 M1.1 企业证据、4 项共享证据、11 项投影和 53 项运行时测试。原有 49 项运行时用例均通过。 |
| Node.js 18.0.0 直接执行完整测试脚本 | 同一快照的 30 个入口均退出 0，含计数的脚本共 227 项。 |
| `npm run test:discovery-browser` | Chrome 158.0.8127.37 退出 0。1440px、390px 各验证三组场景，涵盖国家别名及两条来源、同域企业隔离、M1.1 联系和时间及历史拒绝状态。两种宽度均无页面溢出、脚本错误或旧详情补全调用。 |
| `node --check`、`git diff --check` | 改动的 JavaScript 和 Git 差异均通过检查，提交前核对测试快照与暂存内容。 |

真实 Provider、外部部署、人工企业归属及联系可达性仍待验收。原交接记录的共享索引召回问题留待 M1.3。本轮交付为 M1.2 的独立本地提交，等待审查。

### 收口改动清单

- `src/lead-discovery/company/company-extractor.js`、`company-identity.js`、`company-scope.js`。保留完整组织 URI，在最终判断核对新旧证据中的办事处归属。
- `src/lead-discovery/company/product-scope.js`。修复本体材质、附属特征和并列否定的商品范围。
- `src/lead-discovery/company/country-scope.js`、`public/country-normalization.js`、`public/discovery-model.js`。共用国家别名规则，保留证据值。
- `test/lead-discovery/discovery-pipeline.test.mjs`、`company-index-reuse.test.mjs`、`trade-evidence.test.mjs`、`test/fixtures/m1-2-office-index.json`。覆盖真实发现管线反例、正向对照及父提交索引子集。
- `test/frontend/discovery-model.test.mjs`、`discovery-browser-check.mjs`、`test/runtime/capability-state.test.mjs`、`provider-fixture.mjs`。覆盖实际投影、Chrome 及本机 HTTP 回读。
- `docs/recon-m1-2-handoff.md`。记录补修、验证和 API 实测。

## M1.2 跨来源同主体合并复修

起点为任务分支 `codex/recon-m1-2` 的 `cff8eb57d5055623f92d45ee5b46a35fbdbdaf0e`。任务工作树起初干净，原工作区的 `.gitignore` 改动和 `docx/` 原文件保留。用户提供的 `AGENTS.md` 按原文件放入任务工作树根目录，随本轮的独立提交纳入版本管理。

### 复现和修复

请求 `stainless steel kitchen sink`，目标 `VN`，固定模型给出 `sink`、`stainless steel`、`kitchen` 和空 HS 候选。两页均由 `ProfilePage.mainEntity` 明确指向 Alpine Ltd 的组织节点，来源时间为 `2025-02-07T12:30:00Z`。官网 `/products` 的节点是 `https://alpine.example/entities#company`，有越南地址和水槽经营声明，并用 `Organization.sameAs` 指向 `https://suppliers.example/alpine#organization`。目录 `/alpine` 的组织以 `Organization.url` 指回官网，明确归属的联系是 `sales@alpine.example`。

基线因两份不同 URI 共享同一官网，直接返回 `IDENTITY_DISTINCT_ORG_PROFILES`。真实 `discover` 得到两家公司和两条 Lead。官网公司 `company_4fe514aca9ba4784e5794619` 为 `verified` 但没有联系，目录公司 `company_b1e525ba301c1ecde3f5ad48` 为 `exploratory`，单独持有邮箱。

修复后，组织身份判定区分同一命名空间里的明确不同节点和不同来源各自分配的 URI。只有实际取得的官网页面在其已确认的组织上声明 `sameAs`，且名称、官网和目录的完整组织 URI 相互对应时，才以 `IDENTITY_OFFICIAL_PROFILE_LINK` 合并。共享官网无直接归属依据、链接指向同页另一节点、只有目录单方声明及同司法区税号冲突的四个对照均保持两个候选。原 Acme 两种不同组织 URI、当前页面有无片段、跨国与未限定税号、补全候选隔离及真正同组织两页的对照继续通过。

固定样本合并后保留一家公司和一条 Lead，国家与商品均为 `matched`，资格为 `verified`。两个完整组织 URI、官网 `sameAs`、目录官网声明和原始证据仍可追溯。邮箱状态为 `observed`，每条联系引用仍指向目录及其原始采集时间。交换检索顺序后公司 ID 相同，Lead 仍与该公司关联。

### 实际 HTTP 与旧索引对照

以下节选来自最终干净快照中的本机 `POST /api/lead-discovery`，使用隔离固定样本。返回的 `{ok, run}`、磁盘 JSON 和 GET 逐值一致。所列来源分别支持官网的组织链接和目录的邮箱。

```json
{
  "runId": "c491daec-7803-4ebe-ad8b-d3e432572d38",
  "companyId": "company_4fe514aca9ba4784e5794619",
  "leadId": "ef5440f7-d5e8-4742-aa2d-4fe4d1378d02",
  "qualificationTier": "verified",
  "countryStatus": "matched",
  "productStatus": "matched",
  "profiles": [
    "https://alpine.example/entities#company",
    "https://suppliers.example/alpine#organization"
  ],
  "contact": {
    "id": "contact_d17dadbc-58c0-40b2-927c-002a66839dd6",
    "type": "email",
    "value": "sales@alpine.example",
    "evidenceIds": [
      "ev_b925b8c2-ccb7-47cd-812b-b1537b47d9a1"
    ],
    "status": "observed",
    "observedAt": "2026-12-02T08:47:04.600Z"
  },
  "sources": [
    {
      "id": "ev_c978ea23-9ea3-4335-b3d9-008e74c9fc83",
      "sourceUrl": "https://alpine.example/products",
      "retrievedAt": "2026-12-02T08:47:04.568Z",
      "origin": "fixture"
    },
    {
      "id": "ev_b925b8c2-ccb7-47cd-812b-b1537b47d9a1",
      "sourceUrl": "https://suppliers.example/alpine",
      "retrievedAt": "2026-12-02T08:47:04.600Z",
      "origin": "fixture"
    }
  ]
}
```

用 `git archive` 取出父版本 `9fbc0e5`，在临时目录正常执行 `discover` 并写入 `JsonCompanyIndex`。父版实际保存组织档案键 `https://alpine.example/about`，同时保留完整 URI `https://alpine.example/about#organization`。补修版本从该临时索引复用一条记录并重新抓取固定页面，仍有一家企业、一条 `verified` Lead。公司 ID `company_bbe7a3f58ab5368f74a50b99`、旧联系 ID `contact_3215f0c1-82e2-4642-9506-62aabb540c3a`、证据 ID `ev_72acf942-6d00-4bbe-b6ef-62e03eaf4c81` 与原采集时间 `2025-02-07T12:30:00Z` 均保留。

### 实际验证

| 命令或检查 | 实际结果 |
| --- | --- |
| `node --test --test-reporter=tap '--test-name-pattern=^Identity merge ' test/lead-discovery/discovery-pipeline.test.mjs` | 基线退出 1，精确正例因返回两家公司失败，四个隔离对照通过。修复后同一命令退出 0，5 项全通过。 |
| `node --test --test-reporter=tap test/lead-discovery/discovery-pipeline.test.mjs test/lead-discovery/company-deduplication.test.mjs test/lead-discovery/company-enrichment.test.mjs test/lead-discovery/company-index-reuse.test.mjs test/lead-discovery/company-trade-merge.test.mjs` | 退出 0，41 项通过，覆盖原 A、B、R1 及现有补全、索引与贸易企业归并。 |
| `node --test --test-reporter=tap '--test-name-pattern=^M1.2 identity merge' test/runtime/capability-state.test.mjs` | 退出 0，1 项真实本机 HTTP 用例通过。 |
| `git archive` 与 `node --input-type=module - seed <临时索引>`、`node --input-type=module - verify <临时索引>` | 父版生成索引及补修版复用检查均退出 0，证据和 ID 对照见上。 |
| `npm ci --offline --no-audit --no-fund`、`npm test` | 基于 `cff8eb5` 与本轮改动的干净快照，Node.js 24.14.0、npm 11.9.0，两条命令均退出 0。原 53 项运行时用例和新增 1 项均通过。含计数的脚本共 233 项，含 82 项贸易证据及 11 项投影。R2 的历史办事处证据、R3 的商品与数量及 R4 的地点投影均通过原回归。 |
| Node.js 18.0.0 直接复跑完整测试入口 | 在同一快照中执行 30 个入口，全部退出 0。 |
| `npm run test:discovery-browser` | Chrome 158.0.8127.37，退出 0。1440px 和 390px 各通过历史与拒绝状态、同域企业隔离和所在地别名三组既有场景。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 改动的 JavaScript 语法及 Git 差异通过。 |

本轮改动为根目录 `AGENTS.md`、`src/lead-discovery/company/company-extractor.js`、`src/lead-discovery/company/company-identity.js`、`test/lead-discovery/discovery-pipeline.test.mjs`、`test/runtime/capability-state.test.mjs`、`test/runtime/provider-fixture.mjs` 和本交接记录。真实 Provider、部署和人工业务验收仍待完成，已知索引召回问题留待 M1.3。按本轮授权推送当前任务分支，停在 M1.2 等待审查。
