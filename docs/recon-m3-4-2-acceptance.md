# Recon-AI M3.4.2 验收记录

2026-12-06（香港）。UN Comtrade 国家级统计 Adapter、独立存档和两项确定性指标已通过离线验收。注册档真实数据仍为 **not_verified**。新计划已封存，尚无授权、预留或执行记录。本轮真实贸易 API、搜索、网页采集、模型和市场研究 POST 均为 **0**。

## A–H 验收矩阵

| 项目 | 实测结果 |
| --- | --- |
| A. Git 基线及历史保护 | 通过。重新 fetch 后与批准的 M3.4.1 提交一致。创建独立任务工作树，全部保护对象与本轮开工快照一致。 |
| B. 统计接口及配置 | 离线通过。仅支持 2024 年 VN／SA 的年度进口及 World／中国切片。缺 Key、非法配置、错范围或无授权均为零传输。当前独立 Key 的本地状态为 configured_untested。 |
| C. 官方路径及传输 | 请求构建、权限前置及受控传输通过。覆盖单次预留、序列、重定向、鉴权、限流、超时、取消及流式上限。注册档真实权限待验。 |
| D. 数值及测量 | 通过。大整数及小数由原始 token 归一，原表示、字段状态与估算标记可回查，非法、重复键及超界输入受限。 |
| E. 维度及覆盖 | 通过。区分目录发布、获取、实返行和分区覆盖。错误国家、时间、贸易流、统计分区或镜像范围未进入确定指标。 |
| F. 来源及存档 | 通过。按证据来源隔离，重读、响应完整性、原行定位、不可变版本、重复与冲突、用途隔离通过。 |
| G. 金额和 China 占比 | 合成正反例通过。World 1000 USD 与同口径 China 250 USD 得到 25.00%。缺 World 或来源、分母为零、分子超限、冲突或估值及修订不可比均保持不可计算。 |
| H. 计划与交付 | Node.js 24.14.0 全量 685 通过，含保留的 648 项。新增定向在 24.14.0 及实际 18.0.0 均为 37 通过。已执行历史 opt-in。正式计划核验为未执行、零预留。 |

## Adapter、来源依据和统计口径

实现位于 src/market-statistics。UnComtradeProvider 提供 describeDataset()、fetchAvailability(query, operation) 和 fetchStatistics(query, operation)。独立查询契约把目标范围和请求参数与实返行分开。HS 732410 标记 broader，覆盖不锈钢水槽及洗面盆。显示的是商定商品统计篮子的年度进口额。国家级统计不会写入进口商记录或既有市场报告。当前市场报告配方继续为 market-report-v14。 [M3.4.1 统计契约](recon-m3-4-1-statistics-contract.md)

- **路径和认证。** 官方 Help Center 列出注册档 data/v1/get 及 data/v1/getDa，并给出免费 Data GET 示例和带 period 的大写 getDA 示例。本实现使用 /data/v1/get/C/A/HS 与 /data/v1/getDA/C/A/HS。官方统计页面生成的已认证请求佐证 partner2Code=0、customsCode=C00、motCode=0、breakdownMode=plus 和 includeDesc。另限 maxRecords=10。官方 Explorer 对当前账户开放的 API 产品需登录查看，注册档 getDA 及其 reporterCode、period 过滤的实际兼容性和当前 Key 权限留待实测。只用 UN_COMTRADE_API_KEY，通过 Ocp-Apim-Subscription-Key 传递。 [官方认证与 Explorer](https://comtrade.un.org/en/api-docs) [注册档路径及示例](https://uncomtrade.org/docs/un-comtrade-api/) [官网生成的正式调用](https://comtradeplus.un.org/en/trade-statistics?cl=HS&cmd=TOTAL&flow=X%2CM&freq=M&partner=0&period=202601&reporter=70&type=C) [发布目录说明](https://uncomtrade.org/docs/data-availability/)
- **安全与计量。** 固定 HTTPS 主机、路径、参数与 GET。复用仓库的公网 DNS 地址筛查和绝对截止时间工具，固定通过校验的地址并开启 TLS 证书校验。Provider 串行执行，无授权或预留失败时零传输。读取响应时执行 2 MiB 上限，拒绝非预期压缩和重定向。单次操作最多 15 秒。回执记预留、实际进入 transport 的次数、HTTP 状态，以及可解析的 Retry-After，避免把 DNS 或 TLS 前置失败当作已取得远程响应。429 不等待重发。受控 transport 所得统一标为 fixture。
- **精度和状态。** 无新增依赖。先在有界 UTF-8 JSON token 读取器中保存数字原文本，拒绝歧义重复键，字符串解析交给原生 JSON。系数上限 128 位，指数绝对值上限 128。归一后使用十进制字符串和 BigInt，原 token 与显示值共同保留。null、缺字段、空串、负值、抑制和非法数字分别记录。对数量与重量的占位零保持 unknown。货值零仅在明确原始主值为零且各估值字段无冲突时确认。金额字段分存 primaryValue、cifvalue、fobvalue，单位代码独立保存 qty 和 altQty，净重和毛重分别记录 kg，估算标记未知时不补。 [计值规则](https://uncomtrade.org/docs/trade-valuation/) [数量零值说明](https://uncomtrade.org/docs/how-should-i-interpret-and-use-quantity-data-in-un-comtrade/)
- **实返维度。** 记录实返报告国、伙伴、第二伙伴、年度、频率、HS 实际 H5／H6 及原始分类标志、流向、海关、运输、服务方式、数据集及发布标记。已核范围为 HS 2017／2022 的原始年度货物分类，转换分类和镜像数据不会混入。按正式货物数据集记录标准 USD 货值，估值指标以匹配的官方发布说明和 CIF／FOB 字段为据，不用 primaryValue 推定所有进口都按 CIF。明确不匹配的行保留诊断，关键证据缺失的行保持待核。国家报告机构的具体名称若无证据保持未知，分发渠道及实返报告国分别保存。 [官方响应及元数据示例](https://comtrade.un.org/en/api-docs) [伙伴口径](https://uncomtrade.org/docs/reporters-and-partners/) [正式发布说明](https://comtrade.un.org/en/publication-notes)
- **覆盖与发布。** availabilityVerification、acquisitionStatus、recordVerification、partitionCoverage 分开。HTTP 200 空数组为 empty，原因保持 unknown。上游 count、实返长度、整套目录的 totalRecords 和可证明的切片总量分开，后者本轮保持未知。达到上限、出现分页或超出回执计数时为 partial 或 unknown。目录记录只有在报告国年度及实际分类匹配时才支持 available，不证明目标商品有行。官方目录和货值记录的实际发布证据可定位，但获取时间不填入发布时间。对伙伴角色、贸易制度和估值，本阶段可离线读入匹配同报告国、年份、分类、数据集及发布日的官方 publication notes。目录发布标记只能给出候选版本，只有实返统计行的版本证据与目录相符时才确认行的发布版本。首次真实数据如缺这些字段，占比继续不可计算。
- **独立存档和许可。** 仓库外目录的 market-statistics-v1/{fixture,live} 命名空间用内容 SHA-256 和原子不可变写入。单次获取以响应哈希、查询哈希、JSON 行路径和字段证据 ID 审计。逻辑记录与发布值版本独立，等值的不同原表示共享版本并保有证据路径，冲突同时保留并阻止确定性计算。内部研究、请求、持久化、原响应保留、缓存和衍生分析分别检查，原响应与缓存默认关闭，允许时复核原始数据哈希。缓存读取要求保存与读取两侧允许。对外展示、出口和商业再分发拒绝。 [UN Comtrade 内部使用政策](https://uncomtrade.org/docs/policy-on-comtrade-data-use/#internal-use) [分发政策](https://uncomtrade.org/docs/re-dissemination-of-data/)

## 指标及剩余边界

单年度进口额只读经确认的 World 切片，输出估值、USD、范围、统计维度和字段证据。中国占比对照两个单独核实的切片，要求同统计维度、可证实的同一发布版本、正数 World 分母和不大于分母的分子。BigInt 精确计算，最后一步按 half-even 舍入至两位，附原分子、分母与版本 ID。该占比仅代表报关统计的指定伙伴，不代表全国完整伙伴分布或终端消费。合成样本在 fixture 命名空间，绝不进入 live 目录。

取得真实行前，注册档权限、具体可用期、实返字段及同批发布证据均未确认。若四个批准切片中只有金额、缺少双边伙伴定义或贸易制度，建议后续单独审定对应报告国的官方 publication notes。若行没有可核对的修订 ID 或校验码，需另审取得有据可复核的发布一致性证据。本计划不追加请求。跨年趋势、CAGR、完整伙伴 Top N、多 Provider、报告 UI 与生产报告合成不在本阶段。

## 注册档计划（待授权）

| 绑定 | 值 |
| --- | --- |
| 运行 ID | 065e9a95-2d9f-4b73-8903-1e6338592d11 |
| 计划 SHA-256 | da2e20050fe25993e162f386ef7111c9f0bdfbf8d9b2e3b6cd09c2e0280b1972 |
| 计划代码提交 | b0a51be688f40c617b3b3f46e82c0891b670f725 |
| 仓库外规范目录 | %LOCALAPPDATA%/Recon-AI/trade-acceptance/m3-4-2-registered-2026-12-06 |
| Provider 配置 | UN Comtrade registered_basic，un-comtrade-annual-hs-v1。Key 通过本地配置文件按名读取，configured_untested。进程独立变量存在时优先，计划不保存 Key。 |
| 预算 | 最多 6 个串行 GET，单次 15 秒，响应 2 MiB，整体主动时间 110 秒，前次完成后至少 2 秒。搜索、网页、模型及市场 POST 均为 0。 |
| 现状 | 六项 not_run，reservedAt 全为 null，无实际授权或执行锁。verify-only 校验计划 SHA、物理目录身份与初始回执，0 请求、0 未确认。 |
| 初始回执 SHA-256 | d7665eb64ec6c5ff2a25bea09fefd28d821b8afabce04c8721ce1db134456436 |

主机均为 https://comtradeapi.un.org，路径与参数如下。统计请求的共用参数为 period=2024、cmdCode=732410、flowCode=M、partner2Code=0、customsCode=C00、motCode=0、breakdownMode=plus、includeDesc=true、maxRecords=10。

| 顺序 | 路径 | 变更参数及门槛 |
| --- | --- | --- |
| 1 | /data/v1/getDA/C/A/HS | period=2024，reporterCode=704 |
| 2 | /data/v1/getDA/C/A/HS | period=2024，reporterCode=682 |
| 3 | /data/v1/get/C/A/HS | reporterCode=704，partnerCode=0，仅在 1 确认可用后 |
| 4 | /data/v1/get/C/A/HS | reporterCode=704，partnerCode=156，仅在 1 确认可用后 |
| 5 | /data/v1/get/C/A/HS | reporterCode=682，partnerCode=0，仅在 2 确认可用后 |
| 6 | /data/v1/get/C/A/HS | reporterCode=682，partnerCode=156，仅在 2 确认可用后 |

正式调用须另行绑定该哈希与运行 ID。任何明确鉴权、额度、限流、安全、运输或不可继续的上游错误均停止后续计划。空响应记录缺口，不按零值处理。注册档一次覆盖两个国家的筛选语义和完整性未核实，计划保持单国两次可用性检查。验收 CLI 仅提供 prepare 和 verify-only，后续正式执行通过绑定计划的内部 Operation 入口接入。预留在传输前原子写入，执行锁防止进程异常后重用授权。

## 回归、Git 与历史保护

- 开工重新 fetch。批准基线和实际 origin/codex/recon-m3-4-1 为 4c04058fe8daaf67daee2b9ffff5d5b9cfa9ad7c。实际 origin/main、origin/codex/recon-m3-3 均为 67e6bd24dff69be79395942de10ee036b98ec64b。新工作树从批准基线建分支，初始工作树和暂存区均干净。既有工作树未切换。
- 实际 Node.js 24.14.0 基线全量 648／648。新增 market-statistics 测试入口已加入 npm test。完成后 Node.js 24.14.0 全量 685／685，0 失败、0 跳过。新增实际 Node.js 24.14.0 和 18.0.0 均 37／37，覆盖 4 项无损数值、25 项 Adapter 与安全传输、8 项指标、存档和计划。Node.js 18.0.0 直接执行三个 Node 测试文件。
- 默认回归验证旧版报告回读及 v14 版本链。另在 Node.js 24.14.0 跑 24 项仓库外只读 opt-in，包含冻结 v12 历史报告回放 11 项、v14 真实归档 HTML 重建 12 项、四页多配方回放 1 项。模型替身及本机回环均为离线验证。三份历史报告哈希重算一致。由于无 UI 变更，未执行 Chromium。
- 首轮正式市场验收 24 个文件、R3.2 的 19 个文件与两轮预检 12 个文件、原工作区 64 个受保护文件一致。R4.2 的 239 个文件／280 个路径与 R4.3 的 18 个文件均与历史清单一致。M3.4.1 匿名预览目录当前的 17 个文件逐个哈希一致，原回执验证仍为 stopped、2 次请求。本轮开工时现有 API 配置字节已与旧 R4.3 快照不同，独立 Comtrade Key 存在。本轮仅观察配置，不更改内容，收尾与本轮开工的配置哈希一致。任何 Key、生产配置、原始响应及测试日志均未暂存。
- package-lock.json 无差异。既有采集模块仅导出原有 DNS 筛查，保留企业行为。交付仅含 Adapter、测试、准备入口和本文档。计划绑定上述实现提交，后续验收提交仅增加本文档。

## 阶段状态

| 维度 | 状态 |
| --- | --- |
| engineeringVerification | verified |
| tradeStatisticsAdapterVerification | verified_offline |
| registeredTradeDataVerification | not_verified |
| tradeDataPreviewVerification | blocked_no_usable_data（M3.4.1 历史） |
| remoteSynthesisVerification | verified（R4.3 冻结 SA 证据 v13 合成） |
| remoteModelVerification | failed（R3.2 历史完整业务验收） |
| demoQualification | not_qualified |
| humanConfirmation | pending |

M3.4.2 PREPARED，等待独立代码审查及一轮独立真实取数授权。
