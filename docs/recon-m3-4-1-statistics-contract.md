# Recon-AI M3.4.1 国家级贸易统计契约

状态：设计交付，实施目标为 M3.4.2。市场报告仍使用 `market-report-v14`。本契约将国家贸易统计与企业级交易线索分成两个独立的数据入口。专业统计进入市场报告之前，需要单独审查口径、来源权限和报告配方。

## 1. 可以复用的仓库边界

| 现有模块 | 可复用部分 | 需要独立实现的部分 |
| --- | --- | --- |
| `trade-data-provider.js`、`trade-data-provider-registry.js`、`trade-data-runner.js` | Provider 接口、注入 transport、结构化调用状态与按 Provider 管理能力的方式 | 现有接口要求 `searchImporters` 或 `findImporters`，按企业明细分页和限量。新接口按统计维度查询，独立确认完整性 |
| `api-trade-data-provider.js` | HTTPS、DNS 与地址校验、主机固定、响应限长、限时及取消方案 | 现有实现默认 Bearer Key，参数为企业明细，含内置重试及重定向，使用 `JSON.parse` 读取数值。国家统计需要按资料验证的认证方式、逐传输预算、精确十进制解析和实际行数记录 |
| `operation-context.js`、`run-budget.js` | 可传播的绝对截止时间、`AbortSignal` 与消耗额度的设计 | 现有预算维度针对搜页和业务流程。统计请求按实际传输单独预算，保留每次预留的来源、时间、状态及取消归因 |
| `csv-trade-data-provider.js` | 按文件行定位、字段映射和本地 fixture 的做法 | 现有映射针对进口商、时间容错和 HS 前缀；统计 CSV 须严格读表头、版本、分区和期间，保留原行号、原始小数及缺失标记 |
| `importer-normalizer.js`、`importer-aggregator.js`、`trade-observation.js` 和 `trade-evidence.js` | 溯源和重复记录保护的思路 | 企业名是现有提取和证据的必要条件；企业聚合将明细与上游计数取最大值，且来源国集合可以同时收录原产国和出口国。统计需保留各维度和已知总体，各再分销渠道可指向同一原始统计 |
| `country-hs-resolver.js`、`global-hs-classifier.js`、各国家种子 | 候选 HS、适用市场、权威来源和人工复核信息 | 机器候选及 pending 种子继续等待权威确认。统计记录另存实际分类版本、原始或转换状态、有效期间和与产品范围的关系 |
| `evidence-record.js`、市场 `synthesis.js`、`report-model.js` | 规范证据、引用定位、事实 ID 与模型不可改写事实的机制 | v14 对证据类型、文本与来源的现有校验继续保持。新模块先独立保存结构化统计和证据，后续通过独立配方增加显式的统计事实类型 |

本地核查使用实际 Node.js 24.14.0。贸易 Provider、归一化、聚合、证据、国家 HS、HS 分类、市场报告模型及合成的八个现有测试入口共 122 项通过。纯内存验证另复现了缺 Key 返回 unavailable 且 transport 零调用、缺失 `total` 归零、本地 `limit` 截断后 `hasMore` 为 false、国家统计行被进口商归一化和证据拒绝、原产国与出口国并入企业来源国集合，以及不同 Provider 的相同记录 ID 各自保留。全部为离线验证。

## 2. 试点产品与统计口径

- 暂定报告国为越南 `704` 与沙特阿拉伯 `682`，中国原产时使用伙伴代码 `156`，World 使用数据源明确定义的总体代码。国家展示代码 VN、SA、CN 与统计代码同时保存。World 总量、伙伴明细和镜像记录分开。用同一年度查询稳定口径，等实际元数据确认年度覆盖及数据发布时间。
- 国际 HS 2017 和 HS 2022 的 `732410` 都包含不锈钢水槽和洗面盆，本轮产品是其中较窄的“不锈钢厨房水槽”。设统计商品集合相对产品的 `scopeRelation=broader`，显示“HS 732410 不锈钢水槽及洗面盆”，保留诊断中的产品词用于说明需求端范围。钢制卫生器具配件等其他分类需要单独核对，不从邻近代码补齐。两个版本文字相同也要保存响应使用的实际版本以及原始或转换标记，跨版本比对依赖权威对照、适用期及数据口径。[联合国统计司 HS 2017 分类](https://unstats.un.org/unsd/classifications/Econ/Structure/Detail/EN/2089/732410) · [WCO HS 2022 第 73 章](https://www.wcoomd.org/-/media/wco/public/global/pdf/topics/nomenclature/instruments-and-tools/hs-nomenclature-2022/2022/1573_2022e.pdf?la=en#page=6) · [WCO 版本对照说明](https://www.wcoomd.org/en/topics/nomenclature/instrument-and-tools/hs-nomenclature-2022-edition/correlation-tables-hs-2017-2022.aspx)
- 越南财政部 31/2022/TT-BTC 公报附件列有 `7324.10.10` 厨房水槽与 `7324.10.90` 其他，单位为千克或个。此分类可以进入待验候选。具体统计响应是否有该细分、实际适用版本和期间、是否为本国发布数据，需要核对发布方元数据和查询结果。沙特细分留待权威统计分类与实际数据同样确认。仓库历史种子照原状态保存。[越南政府公报商品目录，第 17 页](https://congbao.cdnchinhphu.vn/CongBaoCP/VanBan/2022/6/37431/41038-1-2022545-54631-2022-tt-btc.pdf#page=16)

## 3. 独立接口与数据对象

新模块建议位于 `src/market-statistics/`。内部接口先采用 `describeDataset()` 与 `fetchStatistics(query, operation)`。前者装载已审核的能力资料，后者只执行请求计划中允许的操作。`operation` 传入注入的 transport、`AbortSignal`、绝对截止时间和持久化的传输预留。Provider 返回查询、分区覆盖率、校验结果、行和证据；检索排序、网页抓取和市场研究 POST 不属于该接口。

| 对象 | 必填字段与约束 |
| --- | --- |
| `MarketTradeQueryV1` | `schemaVersion`、`marketCountry`、`targetProduct`、`reporter`、`partners`、`classification`、`flow`、`frequency`、`periods`、`otherDimensions`、`recordNature`。国家和地区保存代码及代码表。伙伴模式取 `world`、`explicit` 或 `all_detail`，显式伙伴代码唯一并排序。按年使用四位公历年，月度用 `YYYY-MM`，第一阶段只开放年度进口。查询中的分类版本、伙伴口径和统计性质是请求条件，响应须另存实际值 |
| `CommodityScopeV1` | `classificationFamily`、`version`、`code`、`level`、`label`、`validPeriod`、`authorityEvidenceId`、`targetProduct`、`scopeRelation`。范围关系取 `exact`、`broader`、`narrower`、`overlapping` 或 `unknown`。另存 `knownExclusions`、`limitations`、`reviewStatus`、`reviewedAt` 与核验主体。缺失的版本或适用期显式为 unknown；原始数据标记 `original`、`converted` 或 `unknown` |
| `TradeDatasetMetadataV1` | `datasetId`、`publisherId`、`publisherName`、`distributionProviderId`、`originalSeriesId`、`datasetUrl`、`metadataUrl`、`recordNature` 能力、报告国与分类覆盖、频率、伙伴维度和估算标记语义。配置的指向、响应自报的发布者和已核验发布者分别保存。Provider 转供同一原始统计时共享已核验的 `originalSeriesId`，另存各自发布渠道 |
| `TradeStatisticalRecordV1` | `logicalKey`、`recordVersionId`、`datasetId`、`scope`、`dimensions`、`measures`、`quality`、`provenanceIds`。维度保存实际频率和期间、报告国、实际流向、伙伴及角色、第二伙伴、海关制度、运输、贸易统计制度、地理和记录性质。`recordNature` 取 `reported`、`mirror` 或 `unknown`。伙伴角色取 `origin`、`consignment`、`destination` 或 `unknown`，需有资料支持。原产国、发货国及出口国分别存；总体成员或其他特殊伙伴单独标识 |
| `TradeMeasureV1` | `kind`、`value`、`unit`、`currency`、`valuation`、`availability`、`estimated`、`rawField`、`rawLiteral`。贸易金额保留原币种、估值和十进制字符串，`primaryValue`、`cifValue`、`fobValue` 分开；只有资料证实可对应才能映射为同一估值。净重、毛重、申报数量、替代数量分别保存，按单位代码表解析。数值状态取 `present`、`confirmed_zero`、`missing`、`suppressed`、`invalid`，无可用值时用 `null`，不得从空值、无匹配行或标志推导零。估算状态取 `yes`、`no` 或 `unknown`，逐测量值保存 |
| `TradeCoverageV1` | `acquisitionStatus`、`partitionCoverage`、`observedRows`、`declaredTotal`、`pagesRead`、`nextCursorPresent`、`completionEvidenceIds`、`anomalies`。获取状态取 `ok`、`empty`、`unsupported`、`unauthorized`、`rate_limited`、`invalid_response`、`upstream_error`、`timeout`、`cancelled`、`policy_blocked`。完整性独立取 `complete`、`partial` 或 `unknown`，按期间、伙伴和其他切片记录。未知总行数保持 `null`。只有明确响应语义和可核回执支持时才认定达到末页或完整分区 |
| `TradeProvenanceV1` | `evidenceId`、`datasetId`、`originalSourceUrl`、脱敏后的端点和查询参数、`queryHash`、`sourceRecordId` 或响应内原始行号、`retrievedAt`、`publishedAt`、`releaseId`、`responseHash`、原字段定位及仅在许可范围内的原始缓存引用。保留原响应字节的 SHA-256（允许留存时），分开记录原始响应和规范化行的摘要。不得在证据和 URL 放入密钥、请求头或敏感参数 |
| `TradeUsagePolicyV1` | `policyVersion`、`termsUrl`、`checkedAt`、`datasetId`，分别记录请求、内读、缓存、原始留存、展示、再分发、衍生使用的 `allowed`、`conditional`、`prohibited` 或 `unknown`，另存适用的归属文字、缓存期限、覆盖例外及限制。公开号码和可访问端点本身不构成展示、再分发许可。未知、已过期或有冲突时，暂停对应外部操作，缓存命中仍重新核验授权 |

`customs`、`transport` 等维度区分明确总体、明确分类编码和 `unknown`；保密组、未分配或特殊汇总代码保留原义。字段映射按端点 profile 在 fixture 中锁定，例如区分响应的 `classificationCode`、查询选择器 `classificationSearchCode` 与来源转换标志 `isOriginalClassification`。通过文档与实际回执核验之后才从 unknown 升级。发起获取操作前逐次持久化预留，遵循已审定的 Provider 安全策略，撤消、错误和重复启动均不恢复已扣额度。响应 200 后还要验证结构、实际维度、范围和统计状态。

### 精确值与不可变版本

- 统计数值从原始 JSON 数字 token 或字符串读取，存十进制字符串和原值。采用整数系数及十进制位数，内部运算用大整数或有明确舍入规则的等价实现。货值不得经 JavaScript `Number` 或 `parseFloat` 转换，单位换算采用明示的精确比例，禁止隐式换币。加、减、比较及比例按精确值算，展示最后一步使用 round-half-even。超出已审定的格式、规模或国家分类边界时保存异常，暂停派生。
- `logicalKey` 是固定字段顺序的规范数组 SHA-256，至少包含命名空间、原始数据序列 ID、报告国、实际期间和频率、流向、伙伴代码及角色（包括 World、第二伙伴）、实际分类版本与层级及编码、原始/转换分类、记录性质、海关制度、贸易统计制度、运输和该数据集其余分层维度。`measureKey` 还要区分测量类型、单位、币种和估值。未知关键维度的行可保存，不能直接归并或产生确定的指标。
- `recordVersionId` 绑定 `logicalKey`、实际发布或修订标记、规范化测量值和质量标志。抓取时间只属于获取事件；相同发布修订与相同规范值重复返回时保留全部可用的取证路径，统计值只计一次。两个分发商声称转供同一数据时，只有原始发布者、系列、维度和版本经证据匹配才去重。出处不明的重复疑似记录保留，并标出不可参与同源或独立性计算。
- 同逻辑键和发布版本出现不同值时保存全部候选并标记 `conflict`，屏蔽依赖该值的确定指标。发布方证实新修订时增加不可变版本并显式指向前一版本。前台“最新可选”按同一数据集的已核验修订顺序计算，历史报告和链接仍指向原始版本。分区缓存索引绑定查询规范化版本、Provider profile、查询维度和可见性，派生键另绑定实际记录版本、口径映射与指标算法版本。读取保留首次发布时间及最近取证时间。

## 4. 指标、组合证据与输出门槛

参与同一指标的行须具有一致的报告国、期间、流向、贸易制度、商品范围及其版本/转换性质、第二伙伴、币种、估值、运输和海关分区等实际维度。同一数据源的数据发布批次或可证明兼容的版本是另一前提。贸易方向注明进口或出口；报告国到伙伴的原产、转运、目的地含义由数据定义决定。镜像补缺单独展示、单独计算，不混入申报国时间序列。遇到估计转实际、统计边界变化或某年真实为零时显式说明。

| 指标 | 计算及保守结果 |
| --- | --- |
| 年度进口额与趋势 | 优先使用发布者明确的 World 行。年度金额和比较保留相同币种、估值及商品篮子，可报告同比的前提是连续两年都有可比的值且基期大于零。缺年保留断点；贸易额不可当作销量、市场容量或国内消费 |
| CAGR | 同一序列请求期间中的各年通过可比性检查，初值大于零，末值非负。按 `(last / first)^(1 / (endYear − startYear)) − 1` 算；至少跨一个年度。零末值须为明确确认的零。目标精度的舍入可用整数交叉乘法与候选舍入中点比对，避免浮点误差和多次舍入 |
| 单个伙伴进口份额和中国进口份额 | 对应报告国的伙伴进口额除以匹配的 World 进口额。中国占比使用同口径的 CN 行；两笔都经核验且 World 正值才输出。分子大于 World 时报告不一致。只知道伙伴为发货国时按该定义显示。伙伴行缺失时保持 unknown。直接核验的伙伴切片与权威 World 行可支持这一伙伴的单独展示；未遍历完的伙伴列表不能用来计算完整份额分布，也不能自行充当分母 |
| Top N 来源国 | 只从可证明完整的同一伙伴明细分区按精确值降序，金额相同以标准伙伴代码稳定排序。World、集团及未分配等特殊项排除于国家排序并单列；占比仍以匹配 World 总体为分母。达行上限、分页未完成或尚有未知统计分区时保留实取行和缺口，完整全国排名保持不确定 |
| 净重、数量及单位值 | 只有单位已确认时可按准确比例换算，例 `g / 1000 = kg`。件数不能转换为净重，毛净重不能混用，缺值不补。单位价值用相同统计单元的精确金额除以正数的净重或申报数量，按 `USD/kg` 或其他准确单位保留币种、估值和估算标记。单位价值仅描述相关统计量 |
| 未知或不可计算 | `MetricResultV1` 带 `status`、机器可读 `reason`，例如 `DIMENSION_MISMATCH`、`CONFLICTING_REVISIONS`、`UNPROVEN_PARTITION_COVERAGE`、`SUPPRESSED_VALUE`、`ZERO_DENOMINATOR` 或 `TERMS_RESTRICTED`。字段另存 `result`、公式版本、期间/分区、使用的行版本 ID 和字段级证据 ID，以及估算、覆盖和范围 |

World 与伙伴明细、HS 父级与子级、月度与年度、申报与镜像、原产与出口或中转、不同币种各自独立，禁止跨越这些边界直接加总。维度完全匹配且上游定义支持的无重叠分区才可汇总，并保留组成行。单位价值的展示单位明确为海关贸易金额除以申报数量或净重，禁止赋予终端价格含义。指标结果保留确切的分子、分母、各自单位、舍入前精确表达和对应记录行，便于追算。

合成应接收服务器已经计算、校验和授权展示的事实 ID，每条事实关联统计对象、口径、原始行引用及报告归属范围。商业网页引文与年度统计并列，分别解释渠道供货与正式统计口径。HS 732410 的总体数字只覆盖该 HS 篮子，企业自述只限已验证的主体和陈述。多个统计分发渠道复用同一原始数据时只计一个来源，统计序列同时不计为网页独立正文组。统计与商业证据出现不同指标或口径时保留各自事实及原因。模型可引用这些事实，禁止增补、换算或重写其数值及证据。后续市场配方须单独审查，现有 v1–v14 存档继续按原语义读取。

### M3.4.2-R2 沙特发布证据扩展（2026-12-06）

原契约的直接行级要求继续适用于旧计算入口。沙特 2024 年 HS 732410 的派生审核采用 sa-publication-review-v1，分别记录行范围、元数据口径、金额估值、发布证据和计算结果。仅从可复核的授权执行回执和内容寻址归档重放真实数据，保留原始行、逻辑 ID、版本 ID 和逐字段数值证据。

| 发布证据级别 | 判定和使用 |
| --- | --- |
| direct_row_release | 两条行本身携带可核验、相同的发布身份，confirmedReleaseId 有值。仍须核对统计口径和估值 |
| observed_stable_catalog | 原目录完成后取得 World 和伙伴行，且两行取得后复核目录。目录的数据集身份、分类、校验码、首发和末发时间、记录数及范围标志一致，并有可定位的有效 publication notes。金额同口径时，占比可以作为 available_with_limitations 的本机内部分析结果 |
| changed_catalog | 两次目录在已观察到的发布或范围字段上冲突。禁止使用该组旧行生成伙伴占比 |
| unknown | 目录、时序或说明证据不足。占比保持不可计算 |

publication notes 需要与目录和统计范围同时匹配报告国、年度、货物、年度频率、实际分类和数据集身份。在发布说明与目录时间不同的首发场景，仅允许具有相同日历日及相同时间表示基础、明确首发标记和唯一候选的匹配。多份同批候选、修订日期变化、字段缺失或口径矛盾保持待核。元数据的报告币种与 UN Comtrade 发布美元金额分别保留，金额不重复换算。两笔金额可各自验证，组合占比另需统一口径、正数分母和可接受的发布证据。

目录级观测没有事务快照或行级保证。派生记录保持行级 confirmedReleaseId 为空，并携带前后目录证据、各请求时间、精确分子分母、算法版本及使用限制。单独存档，不回写历史数据，不开放缓存共享、导出或商业再分发。 [实际验收](recon-m3-4-2-r2-acceptance.md) · [UN Comtrade 版本说明](https://uncomtrade.org/docs/data-availability/) · [处理与修订](https://uncomtrade.org/docs/un-comtrade-data-pipeline/)

### 纯合成示例

以下数值仅用于说明计算，与真实数据无关。两个年度进口 fixture 都设相同的报告国 `704`、范围较宽的 HS 732410、估值 CIF、币种 USD 以及同一发布版本。

| 夹具记录 | 金额 | 净重 | 派生 |
| --- | --- | --- | --- |
| World 总体 | `1000.00` | `null`，缺失 | 可作同口径占比的分母 |
| 中国原产伙伴 | `250.00` | `null`，受抑制 | 中国占比 `25.00%`，单位价值不可计算 |

如果中国行来自镜像、邻近年度或口径不明的发布版，占比为 `not_calculable` 并保留原因及各行原值。即使两个夹具恰好匹配，也要有独立的完整伙伴分区，才能生成全国来源国排名。

## 5. M3.4.2 最小实现顺序

1. **固定入口、权限和运行预算。** 在 `src/market-statistics/` 建独立的纯归一化与数据集描述入口，首个评估目标为 UN Comtrade 官方统计。只开放已核实的年度进口 HS6、VN/SA 及 World/显式伙伴切片，保留其他维度的原值和未知状态。把准确端点、授权做法、元数据与样例证据随 adapter 审查；不根据现有企业 Provider 自动补出字段。默认离线。后续实际传输单独制定授权、计量与持久化预留。
2. **源适配及精确保真。** 新 adapter 注入受限 transport，执行固定的行数、字节、请求数和截止时间，失败不自动补调。先用本地 fixtures 覆盖正确响应、行数缺失、无匹配、认证/额度错误、压缩或超限响应、截止与中止、数值超安全整数、空值、保密、估算、实际维度与预期不符及完整性未知。文档核查指标字段后再记录适配配置，禁止依赖企业 API 的默认总量或游标语义。
3. **可定位记录与修订。** 将作者/发布者、原系列、制度、数据源、源查询和行指纹纳入独立存档，落实许可检查、跨分发渠道重复、相同修订冲突和召回旧版本。优先复用已有稳定的时间、加密摘要及受控文件写入工具。按字段测试无密钥、不可公开原文件留在仓库外、无历史市场写入。
4. **统计计算和市场合并分步。** 先交付可独立验证的单年度原值和同口径 World/中国占比，覆盖零、缺失、抑制、缺分母、分区错配、估值错配和已证实的可比性。之后在证实范围、连续年度及完整伙伴分区时实现趋势、CAGR 和 Top N。市场合成、可视化与 API 投影需要另行评审，通过新配方引入已校验事实；企业线索、旧版 GET、旧缓存和原始报告维持原路径。

资料适用性、可用额度与现场验证记录见同阶段来源研究及验收文档。本契约仅定义资料得到确认后可用的业务规则。
