# Recon-AI M3.4.3 多年度进口与贸易伙伴分析验收

2026-12-06（香港时间）。阶段结果为 **PREPARED**。沙特 2024 年已归档的 World、China 金额和 China 份额完成离线重算。2022、2023 年尚未正式取数，2024 年全部伙伴明细也尚未取得。

## Git 与适用范围

- 在独立工作树从已批准的 R2 提交 `85abe41d106a3e49e4f5bb58424cf7191e3ad4de` 创建 `codex/recon-m3-4-3`。开始时本地和实际远端 M3.4.2 指向该提交，远端 `main` 为 `67e6bd24dff69be79395942de10ee036b98ec64b`，新分支工作树和暂存区干净。
- 本轮变更集中在独立统计模块、仓库外预检和回放入口、统计测试及本验收文档。锁文件和市场报告模块没有差异，市场报告仍为 `market-report-v14`。使用已锁定依赖，未增加运行依赖。
- 实现及计划绑定提交为 `835a5c2d78b82314ebcebf8ac5d110518dfdfb3d`。其后的交付提交只增加本验收文档。交付与远端可通过 [任务分支的 GitHub 差异](https://github.com/MCpaiqi/Recon-AI/compare/85abe41d106a3e49e4f5bb58424cf7191e3ad4de...codex/recon-m3-4-3) 核对。本轮无合并、部署或下一阶段开发。

## 查询与数据契约

- `market-trade-query-v2` 限定沙特 682、2022 至 2024 年年度货物 C/A、HS as reported、进口 M 和 HS6 732410。该品目是不锈钢水槽及洗面盆，持续标记 `broader`。实际响应的 H5 或 H6、原始分类、商品和汇总维度均逐行复核，`mosCode` 实返必须为 `0`。HS 2017 和 HS 2022 各自保留。仅有相同六位码时跨版比较关闭，未来可按官方对应关系另行审定。 [UN Comtrade 数据参数](https://uncomtrade.org/docs/data/) · [WCO HS 2022 目录](https://www.wcoomd.org/en/topics/nomenclature/instrument-and-tools/hs-nomenclature-2022-edition.aspx)
- `world` 使用伙伴 `0`。`explicit` 以固定顺序编码为 `0,156` 并逐行识别两切片。`all_detail` 限 2024 年，使用 `all`，可能同时返回 World 和其他第一伙伴。请求不发送聚合参数，明确采用第二伙伴 `0`、海关 `C00`、运输方式 `0`。标准查询最多 10 行，全部伙伴计划最多 500 行。旧版查询 URL、哈希和两种执行计划保留原语义。 [官方 API Explorer](https://comtrade.un.org/en/api-docs) · [注册档和免费 Basic 档](https://uncomtrade.org/docs/subscriptions/) · [查询维度说明](https://uncomtrade.org/docs/data/)
- 伙伴分类使用 Comtrade 官方伙伴参考表与 UNSD M49 交叉确认 2024 年有效的国家和统计地区，另存 World、地区集合、未分配和特殊项、未知代码。重复地理别名在此版本保守排除。取得的参考文档哈希记入代码和派生分析，参考文件的下载属于官方分类文档查阅。 [Comtrade 伙伴表](https://comtrade.un.org/en/reference-tables?table=partner) · [官方国家代码](https://uncomtrade.org/docs/country-codes/) · [国家和区域分组](https://uncomtrade.org/docs/country-nomenclature-and-groupings/) · [UNSD M49](https://unstats.un.org/unsd/methodology/m49/overview/)

## 指标、发布证据及伙伴结构

| 项目 | 实际规则 |
| --- | --- |
| 年度金额及中国份额 | 有据的 World 与中国原产伙伴分别计算进口 CIF USD。份额用当年中国金额除以同口径 World。零 World、分子超过 World、估值、币种、伙伴口径或发布不一致时保留原因。 |
| 同比 | 仅比较相邻两年，签名差额除以上年正数基数。分别计算 World 与中国金额变化。缺年保留缺口。 |
| 2022–2024 CAGR | 三年均须有可比记录。两段年度间隔。BigInt 整数平方根与平方比较实现真实的半值舍入，最后一步 half-even 保留两位。真实末期零允许得到 −100.00%，基期零不可计算。 |
| 份额变化 | 用两年未舍入的精确分数相减，最后按半偶舍入为两位百分点。 |
| 分年发布 | 核对当年的目录、metadata、统计正文、取数顺序及前后发布字段。目录变化停止该批计算。传递最弱的有效发布等级。2024 metadata 复用仅限当前目录指纹与冻结 R2 目录完全一致。直接发布与目录观察分别保存，目录稳定的指标写为 `available_with_limitations`，保留采集时间、档案和发布说明证据。 |
| 伙伴观察 | 国家或统计地区按精确 CIF USD 降序，同值按标准代码稳定排序。World 用作分母，地区组织、特殊项、未知项不参与国家排名。保存返回行数、count、上限、分页信号、重复和冲突，并保留可比观察小计与 World 的差额。该差额没有“其他国家”解释。 |
| 全国覆盖 | 已核的 API 合同未提供足以证明该伙伴分区完整的独立总体计数。`count` 不作总体计数。未触及 500 行也不能证明完整。当前输出局部排序与 `nationalRanking=not_calculable`，不分页或扩额度补齐。 |
| 同版本冲突 | 2024 当前目录与冻结目录相同时，比对实际返回的 World 和中国行。冲突保留两次获取和证据，引起冲突的行不供新指标使用。发布版本不同则分别归档，不覆盖旧记录。 |

发布证据同时保存 `direct_row_release`、`observed_stable_catalog`、`changed_catalog` 和 `unknown` 的边界。目录观察不提供事务级快照保证，行中没有明确发布标记时保持 `confirmedReleaseId=null`。不同年度的 datasetCode 和发布日期可不同，各年度需要自己的发布证据。 [数据可用性](https://uncomtrade.org/docs/data-availability/) · [UN Comtrade 数据管道](https://uncomtrade.org/docs/un-comtrade-data-pipeline/)

合成测试样本 World 为 1000、1100、1210 USD，China 为 200、220、302.5 USD。同比两年均为 10.00%，两间隔 CAGR 为 10.00%。China 份额为 20.00%、20.00%、25.00%，2024 年变化为 5.00 个百分点。其他合成测试分别验证负增长、零增长、±半值、超安全整数、缺年、两种 HS 版、零分母、发布变化、重复与冲突。合成样本无真实覆盖声明。

## 真实 2024 年离线回放与权限

1. 使用 `sa-publication-replay.mjs verify` 重开 R1、R2 已授权计划和原始响应，重跑 `loadSaPublicationSources`、`deriveSaPublication` 并与原派生档案 `b05c36727b9efb36da40e6d536d6e89d9ba242a51a51fc04cc9902491891321e` 深度比较。旧 V1 计算保留 `WORLD_UNVERIFIED_SLICE`，R2 计算保留 `available_with_limitations`。World 和 China 原始数值及字段证据未改变。
2. 新增独立分析 `market-trade-analysis-v1`。它通过绑定的原计划、请求和回执、原始字节、时间及发布目录重新验证，不从旧派生 JSON 直接采信状态或金额。正式新来源也必须由批准哈希、认领、逐项预留、结果和原档案一起验证。live 与 fixture 隔离，派生结果按内容 SHA-256 读取并从原始证据深度重算。
3. 新分析在本机另存，ID 为 `c767715b029cad80ceb8da19d9d502caed96e2be8e3f1f9d8be7741c5d458707`，两个 Node 版本均按此 ID 重新打开并验证。实际 H6、一般贸易制度、原产国、CIF USD、`observed_stable_catalog` 与空行级发布 ID 一致。新分析中 2024 World、China 和 China 份额均为 `available_with_limitations`。2022、2023 无请求记录，跨年指标与伙伴排名保持 `not_calculable`。实际数值和第三方响应留在隔离目录。
4. 数据请求需单独授权，派生结果仅供本机内部研究。关闭公共展示、共享缓存、用户导出、商业 API 和第三方模型传输。 [UN Comtrade 数据使用政策](https://uncomtrade.org/docs/policy-on-comtrade-data-use/)

## M3.4.3-LIVE 封存计划

| 绑定 | 核实值 |
| --- | --- |
| 运行 ID | `bb3ef58a-8b3f-4325-af9d-38283c3d8a06` |
| 计划 SHA-256 | `0a5590e84a9aacd0eb8b3b4749d565836f0739eae5259790844c7299870a3fe6` |
| 初始回执 SHA-256 | `af04786cf47a0cc6d18f52d6da38e08192eab0d03934e69220d64ae14000eb1a` |
| 绑定实现提交 | `835a5c2d78b82314ebcebf8ac5d110518dfdfb3d` |
| 独立目录 | `%LOCALAPPDATA%\Recon-AI\trade-acceptance\m3-4-3-sa-trend-2026-12-06` |
| 注册档配置 | `configured_untested`，独立订阅 Key 保持在本机 |
| `verify-only` | 目录物理身份、计划与初始回执均通过。零授权、零认领、零预留、零未确认请求。12 个计划槽均为 `not_run`，`reservedAt=null` |
| 限额 | 11 项基础动作加 1 项条件 metadata，最多 12 次串行 GET。单次 15 秒、2 MiB，整体 210 秒，同一轮相邻请求完成后至少间隔 2 秒。强制固定官方 HTTPS、TLS 及所有 DNS 解析地址校验，请求发送前持久化预留。无重试、重定向、匿名回退或计划外调用。 |

以下路径均以 `https://comtradeapi.un.org/data/v1/` 为前缀，参数次序按封存文件。

| 槽位 | 年度与请求 |
| --- | --- |
| 1–4 | 2022，依次 `getDA/C/A/HS?period=2022&reporterCode=682`、`getMetadata/C/A/HS?period=2022&reporterCode=682`、统计 `get`（World + China）、同一个 `getDA` 复核。 |
| 5–8 | 2023，依次 `getDA/C/A/HS?period=2023&reporterCode=682`、`getMetadata/C/A/HS?period=2023&reporterCode=682`、统计 `get`（World + China）、同一个 `getDA` 复核。 |
| 9–12 | 2024，依次 `getDA/C/A/HS?period=2024&reporterCode=682`、仅当确认目录且不同于冻结版时调用 `getMetadata/C/A/HS?period=2024&reporterCode=682`、统计 `get`（全部伙伴）、同一个 `getDA` 复核。 |

- 2022／2023 统计 URL 为 `get/C/A/HS?period={year}&reporterCode=682&partnerCode=0%2C156&cmdCode=732410&flowCode=M&partner2Code=0&customsCode=C00&motCode=0&breakdownMode=plus&includeDesc=true&maxRecords=10`。
- 2024 统计 URL 为 `get/C/A/HS?period=2024&reporterCode=682&partnerCode=all&cmdCode=732410&flowCode=M&partner2Code=0&customsCode=C00&motCode=0&breakdownMode=plus&includeDesc=true&maxRecords=500`。
- 每年只有前置目录和该发布说明均可匹配，且口径为原产国与 CIF，才取得统计。统计未执行时跳过后置目录，成功空响应仍复核目录并保留数据缺口。401、403、429、安全异常及其他不可继续的上游错误立即停止。CLI 仅支持准备和只读核验。下一轮须按此计划另获授权并完成生产公网 DNS 门槛，再允许正式认领。
- 本轮业务调用计数为贸易数据 API 0、真实搜索 0、网页采集 Provider 0、模型 0、市场研究 POST 0。官方参考文档查阅、Git 同步、测试模拟、零网络回放分开记录。新计划的注册档权限和实际调用效果待实测。

## 验收矩阵及历史保护

| 核验 | 结果 |
| --- | --- |
| A 基线与隔离 | 独立工作树从批准 SHA 建立，原工作区、API 配置及 64 个保护路径复核通过。 |
| B 查询与传输 | 两伙伴独立统计行、限额和 URL allowlist 用生产模块离线验证。首轮注册档 DNS 阻塞计划、R1 六项和 R2 两项分别 `verify-only`，原预留数 1、4、2，未确认数均 0。 |
| C 数值与可比性 | 精确小数、CAGR 两间隔、同比、百分点及所有负例通过。 |
| D 伙伴结构 | 官方伙伴类型、局部排序、重复和冲突、500 行限制通过。正式全国排名未验证。 |
| E 发布证据 | 年度范围和目录一致性通过合成验证。2024 真实已归档口径在 Node 双版本通过，2022、2023 未取数。 |
| F 归档及使用权限 | 新命名空间、内容校验和重算通过，真实值只留本机。旧正式档案清单全部一致。 |
| G 独立与全量测试 | Node.js 24.14.0 全量 `npm test` 722 通过、0 失败、0 跳过。Node.js 24.14.0 和 18.0.0 市场统计定向各 74 通过，新增 13。真实 2024 归档回放双版本通过。Node 18 首次定向暴露该版本缺少 `TestContext.after`，测试清理改用 `finally` 后通过。市场报告历史读取单测在全量内运行。无 UI 变更，未执行 Chromium。 |
| H 计划和交付 | 既有目录受保护，新计划在仓库外封存，准备和只读校验完成。分支交付以最后远端 SHA 核对为准。 |

| 保护对象 | 核验规模及前后相同的 SHA-256 清单 |
| --- | --- |
| M3.4.1 匿名预览 | 17 文件，`e6a189991f23f523efb1d25a7c093d2726d81e492e74bf7c7894e62696c48892`。历史 `blocked_no_usable_data`。 |
| M3.4.2 首轮 DNS 阻塞 | 9 文件，`60cbffb3ea94593572e5fa8c0c2300d0c9e6a75585ba8df659df70f72e233cda`。历史 `security_blocked`。 |
| M3.4.2 LIVE-R1 | 22 文件，`672999a733b5a08918aefedcfbb4f18bd640369ff248db9b8b2a77e1d1c16cd7`。 |
| M3.4.2 R2 | 14 文件，`7af26be604a414f11082fa4994026eac6211292e110cafe1f09b3d0722419a08`。 |
| M3.3 与原工作区 | 首轮市场 24 文件、第二轮 19 文件、模型预检 12 文件、原工作区 64 路径的合并清单 `1f2e77e56bc8c55d7b1d609b008a4a78a13205a56b4a89b6e32229ed618783c1`。R4.2 239 文件／280 路径，`9edaa89c51dbbefb4cc1d25db7e43ac249cb64ac089af55d299aa8b579278f1d`。R4.3 18 文件／18 路径，`b755d58aa1518984075e48a168e036d6a76689cfd58814d5c27fdbf313b6427f`。当前 API 配置仅在本机比对哈希。 |

## 状态与后续条件

| 维度 | 结果 |
| --- | --- |
| `tradeTrendVerification` | `offline_verified`，真实三年序列 `not_run` |
| `tradePartnerStructureVerification` | `offline_verified`，真实伙伴明细 `not_run`，全国完整性 `not_proven` |
| `registeredTradeDataVerification` | 2024 R1/R2 历史沙特 World + China 有效，新年度与伙伴分区 `not_run` |
| `tradeMetricVerification` | 2024 内部金额和份额复算通过，受目录级发布证据限制。真实同比和 CAGR 未验证 |
| `releaseEvidenceVerification` | 2024 `observed_stable_catalog`，行级确认缺失，2022–2023 尚无真实证据 |
| `demoQualification` | `not_qualified` |
| `humanConfirmation` | `pending` |

正式运行的主要限制是 2022 和 2023 年实际发布口径未知，2024 现行目录是否与冻结 R2 版本一致需复核，以及现有 API 无已核实的完整伙伴分区证明。本阶段完成离线交付与计划封存，停在 **M3.4.3 PREPARED**。
