# Recon-AI M3.4.2-R2 沙特统计口径与发布证据验收

2026-12-06（香港时间）。两次获准的注册免费档 GET 均返回 HTTP 200。复用 R1 沙特 World 和 China 各一条真实统计行，补证后，年度 World 进口额、中国原产伙伴进口额均可在本机计算，占比为 available_with_limitations。目录证据为 observed_stable_catalog，两条真实统计行的 confirmedReleaseId 仍为空。既有市场报告保持 market-report-v14。

## 开工、授权与实测预算

| 项目 | 核对结果 |
| --- | --- |
| 仓库与开工分支 | MCpaiqi/Recon-AI，codex/recon-m3-4-2。重新 fetch 后，本地和实际远端均为 5ef6081e0cfcb9c96d0ca69494460c0353f9801b，工作树及暂存区干净 |
| main | 67e6bd24dff69be79395942de10ee036b98ec64b |
| 补证执行代码 | 87fbc7e730d649a2df1b0cd3c41f02626e7bd8a4。逐项比对执行工作树的 97 个文件，工作字节清单 SHA-256 为 39160fa09732f0deaefc6d5e5ed787a79be5ed61507d37947a07781833cfbada |
| 补证运行 ID | b4250c41-ddd7-41e1-8a79-5de20e7e8c99 |
| 计划 SHA-256 | 931810c3f5902ae05b6ad812d079ac94611a42f7689abfe5323cae0b1c1322c1 |
| 初始回执 SHA-256 | b3773dd5ae3052c42af3db34f2f04c91fa15d703840bc14a31cc228e478cd975 |
| 正式目录 | %LOCALAPPDATA%/Recon-AI/trade-acceptance/m3-4-2-sa-metadata-r2-2026-12-06 |
| 仓库外执行脚本 SHA-256 | fd03eb315a39ed111a551ad3254b1b5e9d9f7e497b1063be53be35490dd7f90c |
| 保存的用户授权摘录、执行授权回执 SHA-256 | 6e2cc72ea09509a81887c197c298a8422e294bcf976c4f2dad388c58b2fca7f0、04932cd1bf8c90c0d51cc507c07fb7d7e805be6e2ade11d26192d6042a00b50c |
| 认领前核验 | 核对初始回执、物理目录、零认领与零预留、脚本和原始档案绑定。Node.js 24.14.0，原独立 UN_COMTRADE_API_KEY 格式有效，未输出凭据，未注入测试。10:17:10.375 生产 DNS 校验通过，动态选中 20.101.83.117（IPv4），正式 transport 再次检查 DNS 并开启 TLS 校验 |
| 计量 | 2 次预留、2 次 transport、2 次实际贸易 GET、2 次响应、0 个未确认请求。活动总耗时 9918 ms，前项完成至后项预留 2067 ms。上限 2 次、15 秒/次、2 MiB/次、整体 40 秒、前项完成后至少 2 秒 |

官方 Explorer 公开展示 getMetadata 路径参数及嵌套 notes 示例。帮助中心区分公开档与注册 Data API，注册免费档提供 Data API 和订阅 Key。UN Comtrade 参考客户端明确将带 Key 的 metadata 调用指向 data/v1/getMetadata，并使用 period、reporterCode 查询参数。现场两个 HTTP 200 进一步确认本轮固定注册档调用的可用性。 [官方 Explorer](https://comtrade.un.org/en/api-docs) · [注册 API 路由说明](https://uncomtrade.org/docs/un-comtrade-api/) · [注册档说明](https://uncomtrade.org/docs/subscriptions/) · [UN Comtrade 参考客户端](https://github.com/uncomtrade/comtradeapicall/blob/main/src/comtradeapicall/Metadata.py)

| 请求 | 开始至结果落盘（香港时间） | 实际结果 |
| --- | --- | --- |
| 1. GET https://comtradeapi.un.org/data/v1/getMetadata/C/A/HS?period=2024&reporterCode=682 | 10:17:10.383–10:17:15.356 | HTTP 200，4973 ms，874 B，1 个报告国年度数据集及 1 条发布说明 |
| 2. GET https://comtradeapi.un.org/data/v1/getDA/C/A/HS?period=2024&reporterCode=682 | 10:17:17.423–10:17:20.290 | HTTP 200，2868 ms，593 B，1 条匹配目录记录 |

两项均由生产 Adapter 发起，沿用原生 HTTPS、地址固定、订阅 Key 和发送前不可变预留。仅新沙特计划获准使用 metadata 路由。旧六项计划的路径、预算和回执契约保持可读。越南、World／China 统计重取、批量、匿名回退、重试、重定向、搜索、网页采集、模型及市场研究 POST 均为 0。

## 真实统计 Schema 与出版口径

原 R1 行的底层取数维度均匹配沙特 682、2024、年度货物 C/A、HS as reported、实际 H6、HS 732410、M、第二伙伴 0、C00、运输 0、mosCode 0、六位聚合。两行 isLeaf=true。World 为 isAggregate=true、isReported=false，China 为 isAggregate=false、isReported=true。World 的聚合身份符合汇总切片。两行均含 legacyEstimationFlag，保留数字 token 与证据位置，不赋予未证实语义。grossWgt 原 token 为零，isGrossWgtEstimated=false，测量保持 unknown。primaryValue 与 cifvalue 精确数值各自相等，fobvalue 显式为 null。与合成 fixture 不同，两条真实行都无 datasetCode、datasetChecksum、firstReleased 和 lastReleased。 [R1 真实输入](recon-m3-4-2-live-r1-acceptance.md) · [官方字段示例](https://comtrade.un.org/en/api-docs)

metadata 实返 envelope 字段为 elapsedTime、count、data、error。外层行含 reporterCode、period、typeCode、freqCode、datasetCode 和 notes，唯一匹配为 /data/0/notes/0，匹配 682／2024／C／A／H6 与目录 datasetCode 20682202401202100。说明标记首发，由 General Authority for Statistics（GASTAT）供数。实返字段还包括 publicationDate、publicationDateShort、publicationNote、reporterDescription、importConvFactor、exportConvFactor 及出口口径字段。原文、逐字段证据和 SHA-256 保存在本机。

| 核对维度 | 证据 |
| --- | --- |
| 统计制度 | tradeSystem=General |
| 伙伴角色 | importPartnerCountry=Origin，importPartner2Country=N/A |
| 估值 | importValuation=CIF，实返 CIF 数值与 primaryValue 按无损十进制比对 |
| 币种 | notes 中报告币种为 SAR，官方发布贸易金额采用现价 USD。不二次应用 metadata 的转换系数 |
| 发布时间匹配 | 目录首发及末发时间文字为 2025-07-30T20:44:50.66，notes 的 publicationDate 为 2025-07-30T22:34:35.0849421。两者均未附时区，按相同数据集、报告国、年度、频率、分类和同一首发日核对，明确首发且候选唯一。没有按日期最近排序，也未复制出版时间到统计行 |

[UN Comtrade 贸易估值](https://uncomtrade.org/docs/trade-valuation/) · [现价美元与转换因子](https://uncomtrade.org/docs/conversion-factors-and-current-constant-value/)

## 前后目录与真实归档重放

前后目录身份一致。报告国 682、期间 2024、typeCode C、freqCode A、classificationSearchCode HS、classificationCode H6、isOriginalClassification=true、datasetCode 20682202401202100、datasetChecksum 2102745035、firstReleased、lastReleased、totalRecords 275990 及六个已返回的扩展范围标志均相同。totalRecords 是目录数据集记录数。响应文件包含不同的传输耗时字段，原字节哈希不同。

原目录于香港时间 01:15:02.837 取得。World 请求于 01:15:04.905–01:15:06.257，China 请求于 01:15:08.328–01:15:10.015，均在目录窗口内。新目录于 10:17:20.290 取得，窗口为 32537453 ms（9 小时 2 分 17.453 秒）。UN Comtrade 对同一数据集保留最新可用版本并可能修订。两次目录一致只支持期间观测到稳定，未证实期间内没有任何变化，也不提供事务级快照或行级发布保证。 [UN Comtrade 版本政策](https://uncomtrade.org/docs/data-availability/) · [数据处理及修订](https://uncomtrade.org/docs/un-comtrade-data-pipeline/)

| 验证维度 | 补证前，历史 R1 | 补证后，独立派生 |
| --- | --- | --- |
| 沙特原始统计行 | 两条。rejected 为空，pending 为 partnerRole、tradeSystem | 重放原两条，经已核口径的派生验证均 verified，pending 和 rejected 均为空 |
| 行级发布身份 | 原四个行级发布字段为空 | 继续为空，confirmedReleaseId 继续为 null |
| 目录与出版证据 | 单份旧目录，缺 notes | observed_stable_catalog，前后证据 ID、实际取得时段、唯一 notes 位置及局限均入派生档 |
| World 金额及 China 金额 | WORLD_UNVERIFIED_SLICE，独立 China 金额尚不可验证 | 两笔均为 available，币种 USD、估值 CIF、China 角色为 origin |
| 中国伙伴进口占比 | WORLD_UNVERIFIED_SLICE | available_with_limitations。仅供本机内部分析，算法 sa-china-per-world-half-even-2-v2，用现有精确十进制和 BigInt 计算，最后以 half-even 舍入至两位百分数 |

解析未改写原统计行，金额精确核对到各自 /data/0 的值字段、版本 ID 和证据 ID。运行真实计算得到的分子、分母和占比在本机派生档，GitHub 文档不刊登数值。商品范围保持 broader，即 HS 732410 不锈钢水槽及洗面盆。 [统计契约](recon-m3-4-1-statistics-contract.md) · [UN Comtrade 内部使用政策](https://uncomtrade.org/docs/policy-on-comtrade-data-use/#internal-use)

## 归档、来源绑定与测试

| 新档案 | SHA-256 或内容寻址 ID |
| --- | --- |
| metadata 原始响应 SHA-256 | 72e8bf96c2006b529d7e9af81c82d200b5d4ab8f17b774f5bae2b03839bd689c |
| metadata archiveId | 6eff46e8f9e3eb5419b89998a0cdc6695a28a75f518aa32e42249bd6734f0794 |
| 新目录原始响应 SHA-256 | abda23cc9fb5ad0b42473b3e353cdb2707e3863af248e8e86c9c0f4d7801f82c |
| 新目录 archiveId | 007d96edd95ac95d01dd41bfeab4aa54870f5d914020bc74309c646205d21aae |
| 派生档案 SHA-256／ID | b05c36727b9efb36da40e6d536d6e89d9ba242a51a51fc04cc9902491891321e |
| 正式执行摘要 SHA-256 | e7fb1d672210fc71c2074501b44edea26f951f2bd73af4f7c9a3968e44e3fb80 |

原运行 82f92153-491d-4c7f-a70d-6a09db059b44 的计划 1ea5b9a65bbb2456ca018066f5f7b1c82d1574dbb3c751e81422d579773d23ee 保持原字节。对旧沙特目录、World 和 China 逐项核对了 archiveId、响应哈希、查询及执行回执、UTC 取得时序、原始行定位以及测量字段证据。新派生档使用 market-statistics-derived-v1/live 命名空间，独立于两次取数的原始档案。实盘来源须经计划、回执与内容哈希联验，不能将裸 JSON 或 fixture 认作已核官方元数据。权限仅为本机内部研究，未开放显示、共享缓存、用户导出或商业 API 再分发。

- Node.js 24.14.0 全量 npm test 为 **709 项通过、0 失败、0 跳过**，保留原有 685 项。实际 Node.js 24.14.0 与 18.0.0 的两组新增定向均为 **24 项通过**，涵盖固定范围、请求预算、停采、metadata 选择冲突、目录变化及精度、批准来源、独立金额、派生重启回读和权限。生产 UI 未改，未执行 Chromium。
- 双版本另分别执行实际五份归档 opt-in，均按相同派生 ID 重读并深度比较重算结果。后验 verify-only 为 requestCount=2、unconfirmed=0。核验及重放不发送贸易请求。
- M3.4.1 匿名档案 17 个文件、首轮 security_blocked 目录 9 个文件、R1 正式目录 22 个文件均逐项哈希一致。历史市场与模型正式档案、原工作区 64 个受保护路径和开工时的 API 配置均核验一致。

## 阶段交接

| 维度 | 状态 |
| --- | --- |
| registeredTradeAccessVerification | verified_for_tested_requests |
| registeredTradeDataVerification | verified_sa_scope_and_valuation，两条原始行保留原历史状态 |
| tradeMetricVerification | verified_internal_with_limitations |
| releaseEvidenceVerification | observed_stable_catalog |
| demoQualification | not_qualified |
| humanConfirmation | pending |

沙特样本已具备进入 M3.4.3 **独立评审**的本机技术证据。行级发布保证、越南实盘样本与对外使用许可仍待确认。如果后续目录变化，需要另行评估在一个受限响应内查询两个伙伴以缩短暴露窗口，同时依旧验证上游是否提供明确行级发布证据。本轮停在 M3.4.2-R2，不合并 main，不开始 M3.4.3。
