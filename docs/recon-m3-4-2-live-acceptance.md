# Recon-AI M3.4.2-LIVE 注册档验收

2026-12-06（香港时间）。已按授权认领封存计划。第一项因本机解析得到非公网可达地址，被 Adapter 在创建 HTTPS 请求前拦截。**1 次预留、1 次传输函数调用、0 次发出的贸易 HTTP GET、0 条真实统计行**。后五项均未预留。注册档远程权限、实际返回结构和统计指标仍待验证。

## 开工核验与授权

| 项目 | 实测 |
| --- | --- |
| 仓库和分支 | MCpaiqi/Recon-AI，codex/recon-m3-4-2 |
| 审查 HEAD | b227c0d9de6b0d9a9a112af6a8e723761714c196，重新 fetch 后本地与 GitHub 实际分支一致 |
| main、历史分支 | main 与 codex/recon-m3-3 均为 67e6bd24dff69be79395942de10ee036b98ec64b，codex/recon-m3-4-1 为 4c04058fe8daaf67daee2b9ffff5d5b9cfa9ad7c |
| 计划绑定实现 | b0a51be688f40c617b3b3f46e82c0891b670f725。审查 HEAD 相对它仅新增 R2 验收文档，开工工作树、暂存区干净 |
| 工作源码 | 比较绑定提交的 Git blob 与本机实际执行文件，97 个文件一致，含 src、依赖及测试入口。原始工作字节清单摘要 b798c7679dc44c1c6320093db4b69b0b65880127a43601942af660e99e80c1cf |
| 运行 ID | 065e9a95-2d9f-4b73-8903-1e6338592d11 |
| 计划 SHA-256 | da2e20050fe25993e162f386ef7111c9f0bdfbf8d9b2e3b6cd09c2e0280b1972 |
| 初始回执 SHA-256 | d7665eb64ec6c5ff2a25bea09fefd28d821b8afabce04c8721ce1db134456436 |
| 物理目录 | %LOCALAPPDATA%/Recon-AI/trade-acceptance/m3-4-2-registered-2026-12-06，实路径与物理目录身份核验一致 |
| 配置与安全 | Node.js 24.14.0，沿用 prepare 的显式本地配置文件来源，只取 UN_COMTRADE_API_KEY。Key 格式有效，未加载无关 Provider 凭据。原生 HTTPS，TLS 证书校验开启，无测试注入 |
| 仓库外执行脚本 | m3-4-2-live-verification/run-registered-acceptance.mjs，SHA-256 919a418b9552d86123f9d3d9eeb705607b423b62feb89b678bfcd0914b75d625。发送前语法、计划顺序和跳过规则、无授权零传输及代码绑定检查通过，离线证明 SHA-256 2a37302de59da0bc36af93ddf7ff4d855e700b769f6c6848c6333d8a7a4cfddb |

现有 verify-only 预检确认六项均为 not_run、reservedAt 均为 null，零请求、零既有授权、零认领。外部脚本在正式认领前再次比对计划、初始回执和代码字节，持久化此次授权、执行脚本指纹、计划预算及各请求哈希。执行使用既有 openAuthorizedTradeOperation、UnComtradeProvider、StatisticsRepository 和 calculateTradeMetrics。未改 Adapter、计划或运行时源码。 [已审查实施验收](recon-m3-4-2-acceptance.md)

## 六项计划与实际计量

主机为 https://comtradeapi.un.org。目录路径为 /data/v1/getDA/C/A/HS，统计路径为 /data/v1/get/C/A/HS。统计查询沿用 period=2024、cmdCode=732410、flowCode=M、partner2Code=0、customsCode=C00、motCode=0、breakdownMode=plus、includeDesc=true、maxRecords=10。 [官方注册档说明](https://uncomtrade.org/docs/un-comtrade-api/)

| 序号与场景 | 变量 | 预留、执行与响应 |
| --- | --- | --- |
| 1. 越南目录 | period=2024，reporterCode=704 | 00:46:33.445 预留，00:46:33.463 写结果。security_blocked，Adapter 耗时 20 ms。HTTP 状态、响应大小和 Retry-After 均不可用。 |
| 2. 沙特目录 | period=2024，reporterCode=682 | not_run。前项触发安全停采，未预留。 |
| 3. 越南 World | reporterCode=704，partnerCode=0 | not_run，未预留。 |
| 4. 越南中国伙伴 | reporterCode=704，partnerCode=156 | not_run，未预留。 |
| 5. 沙特 World | reporterCode=682，partnerCode=0 | not_run，未预留。 |
| 6. 沙特中国伙伴 | reporterCode=682，partnerCode=156 | not_run，未预留。 |

授权上限为 6 次，单次 15 秒及 2 MiB，全轮主动时间 110 秒，前一次完成后至少间隔 2 秒。脚本计时 46 ms。Adapter 在进入 transport 函数前递增 transportAttempts，因此回执的 1 代表已经消耗的预留与调用尝试。已审查 transport 先检查目标，再解析并验证 DNS，最后才创建 HTTPS 请求。本次在 DNS 地址安全检查阶段停止，实际发出 HTTP GET 为 0。没有响应包络可核验，不能判定注册档权限、Key 是否被远程接受或上游是否限流。重试、重定向、匿名回退、额外元数据、搜索、网页采集、模型和市场研究 POST 均为 0。

### DNS 边界复现

事后只运行系统 DNS 查询与现有地址检查，未发贸易 HTTP 请求。comtradeapi.un.org 返回一个位于 198.18.0.0/15 的 IPv4 地址。该地址段为基准测试保留，并非全球可达。用该保留段地址离线复现时，resolvePublicAddress 在固定安全参数下拒绝，公网地址合成对照通过。封存首项 URL 的固定路径及查询构造复核一致。由此可复现已记录的发包前安全拦截。当前记录不足以确定是哪一层本机网络组件提供了该解析结果。 [IANA IPv4 特殊用途地址表](https://www.iana.org/assignments/iana-ipv4-special-registry)

## 字段存在性与实际统计结果

没有可用性或商品查询响应，所以实返字段均为**未观察**，不判为缺字段或上游返回零行。官方文档示例列用于说明公开目录、公开统计预览及发布说明的区别。它们不决定注册档实返契约。Fixture 列为本仓库的人工样本。 [官方 API 响应示例](https://comtrade.un.org/en/api-docs) [目录发布说明](https://uncomtrade.org/docs/data-availability/)

| 字段或口径 | 官方文档示例 | M3.4.2 合成 fixture | 本轮真实响应 |
| --- | --- | --- | --- |
| reporterCode、period、typeCode、freqCode | 目录、统计预览均示例 | 目录与统计行均有 | 未观察 |
| classificationCode、classificationSearchCode、isOriginalClassification | 目录及统计预览有示例，分别表达实际分类、搜索分类和是否原报 | 目录与统计行均有 | 未观察 |
| datasetCode、datasetChecksum、firstReleased、lastReleased、totalRecords | 目录示例有五项。totalRecords 指目录所描述数据集的行数 | 目录有 datasetCode、datasetChecksum、lastReleased、totalRecords，统计行人工复用了前三项发布身份 | 未观察 |
| cmdCode、flowCode、partnerCode、partner2Code、customsCode、motCode、mosCode、aggrLevel、isLeaf | 统计预览示例有 | 统计行有请求维度，正例含 aggrLevel，isLeaf 未强制提供 | 未观察 |
| isReported、isAggregate | 公开预览示例展示片段未确认这两项在注册档的存在性 | 统计行示例显式提供 | 未观察 |
| primaryValue、cifvalue、fobvalue、qty、altQty、单位代码、netWgt、grossWgt、估算标记 | 官方统计示例展示货值、重量和数量字段，且部分估算标志有示例 | 合成人工覆盖精确十进制、空值、未知、抑制和估算 | 未观察 |
| tradeSystem、importValuation、importPartnerCountry、publicationDate | 官方 getMetadata 的 notes 示例展示 | 单独传入合成 notes，统计行不自行提供 | 本次计划没有 getMetadata，未观察 |

VN 和 SA 的年度数据集均未确认可用。商品统计原始行、维度匹配行、完整校验行、可计算指标分别为 0。两个市场的现有 calculateTradeMetrics 输出均为 not_calculable，annualImport 和 chinaShare 的原因均为 WORLD_SLICE_NOT_RUN。中国伙伴金额亦未取得。原始货值、计量、实际分类和发布字段均未知，因此没有金额可以披露。后续同 HS6 统计仍按 broader，包含不锈钢水槽及洗面盆。

## 证据、事后核验与回归

- 按官方内部研究政策启用了本机记录与必要原始响应留存，缓存、对外展示、导出和商业再分发保持关闭。本次拦截发生在响应之前，没有响应哈希、证据 ID 或 archiveId，没有需要重启回读的统计档案。错误响应正文也未取得。正式执行目录、审计记录和执行脚本都在仓库外。 [内部使用政策](https://uncomtrade.org/docs/policy-on-comtrade-data-use/#internal-use) [许可协议](https://comtrade.un.org/en/license-agreement)
- 另一个 Node 进程只读核验了原计划、物理目录、初始回执、执行认领、副本哈希、单条预留和结果、五项未预留以及离线指标重算。既有 verify-only 返回 executionStarted=true、requestCount=1、unconfirmed=0。其 state 值 configured_untested 表示原封存配置状态，正式执行补充回执为 stopped。回执核验期间贸易 HTTP 为 0。
- 阶段性定向回归实际在 Node.js 24.14.0 跑 37 项，通过 37，失败和跳过均为 0。此轮仓库仅新增本验收文档，沿用被审查实现 685 项全量、Node.js 18.0.0 定向及 v14 历史回读记录，未重跑这些项目。正式市场报告仍是 market-report-v14。
- M3.4.1 匿名预览 17 个文件逐字节一致，历史回执仍为 stopped、2 次传输。首轮市场验收 24 个文件、R3.2 市场验收 19 个文件、两轮模型预检 12 个文件、R4.2 239 个文件／280 个路径、R4.3 18 个文件、原工作区 64 个受保护文件和本轮开工时配置均保持一致。此前正式档案、原始响应、私密配置、凭据及完整请求头没有进入本次 Git 差异。

| 本轮审计文件 | SHA-256 |
| --- | --- |
| live-authorization.audit.json | 25dbb32913654317b3109fbe96463ecaec376194982ae77f692f85478eadc0b3 |
| execution-claim.json | c17b43060fed988285a11b4c5f2e2a071850efcfded5be080fcd119ef0681e87 |
| request-1.reserved.json | 8852d2f0abf529e89cd8d2602195d8ec7d6b4ad7f654fddfc6111035d84b02f4 |
| request-1.result.json | 77ad1a8f4b3373a6fda0481a7190fb2e8ebcc79f06c32e39c7168c41aab65194 |
| request-1.archive-audit.json | 1e184da6e0ca09aeecc205f69d257439d372adcdc32c8c5125e48c263ee07913 |
| live-summary.audit.json | ea43d15e9798ac152a240651b02314c3ac0946ac3e2657550faf8bc27e99f3ad |
| internal-metrics.audit.json | 01cbfe9d3dc3dfdede4c876c55227e5db19d467a61601643a1582f322cf26104 |

## 后续最小处理方案

先只读核实正式运行环境对 comtradeapi.un.org 的系统解析满足现有公网地址规则，保留 DNS 固定、TLS 校验及地址检查。恢复可用网络后另行封存和授权取数。本轮认领和预留仍然有效，旧计划不会用于重跑。

若后续取得商品统计行但缺口径说明，再单独审核并授权最小 publication notes 查询。注册档候选为 /data/v1/getMetadata/C/A/HS，主机 comtradeapi.un.org，参数 period=2024 和已取得目标统计行的 reporterCode=704 或 682。官方材料列出注册档路径和公开示例，注册档筛选效果尚待实测。核对实际报告国、年度、分类、datasetCode、tradeSystem、importValuation、importPartnerCountry 和 publicationDate。若实返统计行依然没有发布版本证据，目录的 datasetCode、datasetChecksum 或 lastReleased 不能当作该行已确认的修订。应单独审查官方可复核的同批发布证据，继续保留不可计算状态。 [官方注册档路径](https://uncomtrade.org/docs/un-comtrade-api/) [官方元数据字段示例](https://comtrade.un.org/en/api-docs)

## 阶段状态

| 维度 | 状态 |
| --- | --- |
| tradeStatisticsAdapterVerification | verified_offline。真环境安全拦截及受控停止已观察 |
| registeredTradeAccessVerification | blocked_pre_http，未验证远程注册档权限 |
| registeredTradeDataVerification | not_verified，未取得目录与统计响应 |
| tradeMetricVerification | not_calculable |
| tradeDataPreviewVerification | blocked_no_usable_data，M3.4.1 历史不变 |
| demoQualification | not_qualified |
| humanConfirmation | pending |

本阶段停在 M3.4.2-LIVE，等待独立审查。
