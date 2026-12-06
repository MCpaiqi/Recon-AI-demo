# Recon-AI M3.4.2-LIVE-R1 注册档取数验收

2026-12-06（香港时间）。新计划执行完成。4 次真实 GET 均返回 HTTP 200。越南可用性查询返回空集，该国两项商品查询未执行。沙特可用性查询匹配 1 条目录记录，World 和中国伙伴各返回 1 条 HS 732410 统计行。两行与封存查询维度一致，原始数值已留档，统计制度、伙伴角色及行级发布版本证据仍待确认。年度 World 金额、中国伙伴金额和占比均为不可计算。

## 授权、Git 与 DNS

| 核对项 | 实际结果 |
| --- | --- |
| 分支 | MCpaiqi/Recon-AI，codex/recon-m3-4-2 |
| 执行绑定 | dd121cad8ae780986156055c06d18b7f7997c49d。重新 fetch 后本地和实际远端 SHA 一致，工作树和暂存区干净。与原实现 b0a51be688f40c617b3b3f46e82c0891b670f725 相比只有三份验收文档 |
| 实际源码校验 | 对照绑定提交逐项校验 97 个本机文件。工作字节清单 SHA-256 为 b798c7679dc44c1c6320093db4b69b0b65880127a43601942af660e99e80c1cf |
| 运行 ID | 82f92153-491d-4c7f-a70d-6a09db059b44 |
| 计划 SHA-256 | 1ea5b9a65bbb2456ca018066f5f7b1c82d1574dbb3c751e81422d579773d23ee |
| 初始回执 SHA-256 | 8e2241ad46661636fbbef349d63919a2f4c753987a2d718ee6a4602bd45f6f5b |
| 正式输出目录 | %LOCALAPPDATA%/Recon-AI/trade-acceptance/m3-4-2-registered-r1-2026-12-06，真实物理目录与计划绑定一致 |
| 配置与入口 | Node.js 24.14.0，UN_COMTRADE_API_KEY 来自原显式本地配置文件。原生 HTTPS，TLS 证书校验和生产地址规则开启，无测试注入 |
| 执行脚本 | 从已审查的仓库外脚本复制，仅改 R1 绑定值、授权记录来源及认领前 DNS 门槛。R1 脚本 SHA-256 为 2300861e6d62bba15281133a0be95712a5d100287a4541c3d8507f4504604a5e。Adapter 和仓库运行时源码未改 |
| 认领前状态 | 现有 verify-only 通过。六项均为 not_run、reservedAt 均为空、零执行认领、零预留。计划与初始回执保留原字节 |

01:14:46.754 再次完成 Windows A／AAAA 和 Node.js 系统查询。两者仅返回 20.101.83.117（IPv4），全部实返地址通过生产规则。01:14:52.888，脚本在认领前用真实系统 lookup 和固定参数 resolvePublicAddress(officialHost, lookup, false) 再校验，通过后于 01:14:52.893 认领。该地址来自动态 DNS，正式 transport 内仍按原规则解析和校验。认领前 DNS 证明 SHA-256 为 9e7296bc246d80d8a71e8ef32811789420892b19e63755c694ef4805b22af155。此前正式安全停采的回执及 R1 的 DNS 阻塞记录均保留。 [此前正式执行的安全拦截](recon-m3-4-2-live-acceptance.md) [此前 R1 DNS 阻塞记录](recon-m3-4-2-live-r1-prepared.md)

## 请求结果与计量

主机为 https://comtradeapi.un.org。目录路径为 /data/v1/getDA/C/A/HS，统计路径为 /data/v1/get/C/A/HS。年度为 2024。统计参数固定为 cmdCode=732410、flowCode=M、partner2Code=0、customsCode=C00、motCode=0、breakdownMode=plus、includeDesc=true、maxRecords=10。以下时间为香港时间。 [UN Comtrade 注册档接口说明](https://uncomtrade.org/docs/un-comtrade-api/)

| 序号及场景 | 预留时间 | HTTP、耗时、响应大小 | 实际输出 |
| --- | --- | --- | --- |
| 1. 越南目录 704 | 01:14:52.896 | 200，2726 ms，58 B | count=0、data 空，availabilityVerification=empty |
| 2. 沙特目录 682 | 01:14:57.695 | 200，5144 ms，593 B | 1 条匹配目录记录，availabilityVerification=available |
| 3. 越南 World 704／0 | 无 | 未发送 | not_run，availability_not_confirmed |
| 4. 越南中国伙伴 704／156 | 无 | 未发送 | not_run，availability_not_confirmed |
| 5. 沙特 World 682／0 | 01:15:04.905 | 200，1353 ms，1049 B | 1 条匹配原始统计行，recordVerification=unconfirmed |
| 6. 沙特中国伙伴 682／156 | 01:15:08.328 | 200，1688 ms，1049 B | 1 条匹配原始统计行，recordVerification=unconfirmed |

4 次已持久化预留、4 次 transport 调用、4 次实际发出的贸易 GET、4 次有效 HTTP 200 JSON 响应、2 条维度相符的原始统计行、0 条满足完整业务验证的统计行。串行活动总耗时 17133 ms。前一项结果落盘至下一项预留分别间隔 2074、2067、2071 ms。未触发停采条件。重试、重定向、匿名回退、额外元数据、搜索、网页采集、模型及市场研究 POST 均为 0。

以上证实本机在本轮持配置 Key 访问了所测注册档接口，四项已执行请求均正常返回。越南空集只说明该目录请求未返回匹配记录，原因仍为 unknown，不能据此判断越南进口额为零或数据尚未发布。

## 实际口径、Schema 与指标

沙特目录行返回 reporterCode=682、period=2024、typeCode=C、freqCode=A、classificationCode=H6、classificationSearchCode=HS、isOriginalClassification=true。datasetCode、datasetChecksum、firstReleased、lastReleased、totalRecords 均有原值，完整保存在目录档案。目录的 totalRecords 属于目录所描述的数据集，不能用作 HS 732410 的统计行总数。

两条商品统计行实返 682、2024、C、A、H6、HS、原始分类 true、M、732410、第二伙伴 0、海关 C00、运输 0、mosCode=0、aggrLevel=6，分别对应伙伴 0 和 156。World 行的 isAggregate=true、isReported=false，中国伙伴行的 isAggregate=false、isReported=true。两行 isLeaf=true。两条查询的 observedRows 各为 1，partitionCoverage 仍为 unknown，单一伙伴查询不能证明全国伙伴分区完整。HS 732410 的范围继续标为 broader，包含不锈钢水槽及洗面盆。 [官方 API 字段示例](https://comtrade.un.org/en/api-docs) [HS 分类及统计契约](recon-m3-4-1-statistics-contract.md)

| 项目 | 实返证据与当前判定 |
| --- | --- |
| 货值字段 | 两行的 primaryValue、cifvalue 均有精确数字 token，逐一比对归档 rawLiteral。当前测量字段解析为 USD／CIF。fobvalue 两行均显式为 null。行级估值仍需要 publication notes 核实 |
| 数量和重量 | qty、altQty、两组单位码、netWgt、grossWgt 均返回数字 token，四个估算标志均返回。grossWgt 的 token 已保留，现有 Adapter 将其测量可用性保持为 unknown |
| 与合成 fixture 的关键差异 | 合成统计行携带 datasetCode、datasetChecksum、lastReleased，真实统计行没有这三个字段，也没有 firstReleased。真实统计行额外携带 legacyEstimationFlag。沙特目录有发布标记，当前 Adapter 没有将其补写为统计行版本 |
| 伙伴角色和贸易制度 | 两个真实统计行均没有 tradeSystem、partnerRole、importPartnerCountry、importValuation，本轮没有请求 publication notes。Adapter 的 pending 为 partnerRole、tradeSystem，rejected 为空，两行均 unconfirmed，confirmedRelease 为 false |
| 离线重算 | 越南 World 与中国伙伴指标为 not_calculable，World 切片未执行，原因 WORLD_SLICE_NOT_RUN。沙特年度 World、可用的中国伙伴金额及占比仍为 not_calculable。计算入口返回 WORLD_UNVERIFIED_SLICE。货值 token 存在不替代市场统计验证 |

如后续需要补证，在另行授权后可审核针对沙特 682／2024 的官方 publication notes，核对伙伴定义、统计制度和估值。行级发布一致性仍须有独立证据。 [UN Comtrade 发布说明及估值](https://uncomtrade.org/docs/trade-valuation/)

## 档案、零请求验收与保护

四个成功响应均由 StatisticsRepository 以 live 证据来源存于正式目录，包含原始响应、查询哈希、出处和 UTC 取得时间。两条真实统计行各以 /data/0 为原始位置，逻辑 ID、版本 ID 与逐字段证据 ID 保留。精确数值仅留本机内部档案，补充逐字段复核文件 internal-precision.audit.json 的 SHA-256 为 71777b8f0ef32977b53e9c0602a6294ecbf163b66b2b6e28ef8ee298ab7ded20。本轮没有启用共享缓存、再分发或对外数据展示。 [UN Comtrade 内部使用规则](https://uncomtrade.org/docs/policy-on-comtrade-data-use/#internal-use)

| 归档 | 原始响应 SHA-256 | 不可变 archiveId |
| --- | --- | --- |
| 越南目录 | 60c4c154485ba75bdbf6fabc6c035565c54d67069e23134abeac858b6298325c | 2bd14076cf9f79f22983fc05694b3f21f62155ac6993433ff31cfabba0af2b09 |
| 沙特目录 | 0349ac8ac20cce7ee30f87b4c0e23ebbe33a9c037ca82c932ee92cce6e91a3af | cee7e8ef06f3549c58f54d20634132cedc2d9ce4a683b79857e8aa15cc0a6855 |
| 沙特 World | f2e6ec79f05aa3a28fef2154aae906646af291a6617ed9562e67d0135894450f | 3ddeb1041aa66982df1a66d091b233903bfa6fd11e7b8f0cfaef9aead64c54c6 |
| 沙特中国伙伴 | c6dc3b04b9bd1ab791793e28058f06fd533f259fe3f77e19241f266ad618d11c | c0468242ec413fad5b8cd97d9f45cdb4e532e2c061b0c5f572d74567953e2c42 |

在独立进程中完成 verify-only、逐档重读、原始 SHA-256 比对、查询及证据定位复核、指标离线重算。认领为 true，requestCount=4，unconfirmed=0。启动前授权、执行认领、执行摘要 SHA-256 分别为 b4094887343c6e702d7d13f3717bc3d302203af2d5cb52555db24176f834c228、5effa8f5a4bcac86e1e45dcf86c1460b354770b9c36ce4d5e1dcde75da74f312、df0c0d617b06a498982b8189f698a2886d52b508a9a9e623eb20cb4221044b3a。初始回执和封存计划 SHA-256 与认领前一致。

- 旧 security_blocked 正式运行 9 个文件、M3.4.1 匿名预览 17 个文件逐项哈希一致。旧运行仍为已认领、1 次消耗预留、0 个未确认结果，未覆盖旧授权和回执。
- 首轮市场验收 24 个文件、R3.2 的 19 个文件、两轮模型预检 12 个文件、R4.2 的 239 个文件／280 个路径、R4.3 的 18 个文件、原工作区 64 个受保护文件及本轮开工时 API 配置均通过完整性核验。
- Node.js 24.14.0 定向 37 项通过，0 失败、0 跳过。本轮仓库只新增验收文档，未重跑 685 项全量测试。市场报告保持 market-report-v14，main 和历史分支未更改。

| 维度 | 状态 |
| --- | --- |
| tradeStatisticsAdapterVerification | verified_offline，真环境取回及档案重读通过 |
| registeredTradeAccessVerification | verified_for_tested_requests |
| registeredTradeDataVerification | partial，沙特两条待核行已保全，越南数据未确认 |
| tradeMetricVerification | not_calculable |
| tradeDataPreviewVerification | blocked_no_usable_data，M3.4.1 历史结果保持 |
| demoQualification | not_qualified |
| humanConfirmation | pending |

停在 M3.4.2-LIVE-R1，等待独立审查。
