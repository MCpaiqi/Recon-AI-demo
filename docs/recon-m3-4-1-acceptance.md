# Recon-AI M3.4.1 验收记录

在 `codex/recon-m3-4-1` 完成国家级贸易数据源研究、统计契约和最小真实预览。匿名预览实际执行 2/4 次。越南 World 返回 HTTP 200、零条记录，越南中国伙伴返回 HTTP 429 并触发停采。沙特两项未预留、未发送。本轮没有可用于计算的统计行。

官方能力及许可见[数据源研究](recon-m3-4-1-data-source-research.md)。接口、证据和后续开发边界见[统计契约](recon-m3-4-1-statistics-contract.md)。

## A–H 验收矩阵

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| A. Git 基线及历史保护 | 通过 | 开工重新 fetch 后，任务分支、`main` 与历史 M3.3 分支的本地和实际 GitHub 引用均为审查基线。现有工作区、历史目录和当前 API 配置的路径及哈希复核一致。 |
| B. 官方能力矩阵 | 已完成文档核查 | UN Comtrade、GASTAT、越南 NSO／海关、Vietnam Trade Portal、World Bank WITS。具体请求方式、已知口径及未证实字段逐项记录。 |
| C. 商业许可和成本 | 边界已记录，商业发布仍待确认 | 区分匿名、免费注册和付费接口。分列内部留存、用户可见输出、收费产品、导出和 API 的权利与成本。未采购或申请账户。 |
| D. HS 分类 | 通过 | 2017 和 2022 的 732410 均包括不锈钢水槽和洗面盆，范围 `broader`。VN `73241010` 保持待核候选。实际数据分类因无行仍为 `unknown`。 |
| E. 最多四次公开预览 | 执行和计量通过，取数受阻 | 两次串行、两条预留、一次空响应、一次限流、后两项 `not_run`。 |
| F. 真实数据及业务指标 | 响应壳校验通过，数据层未验证 | 两份 JSON 验证完成，未取得统计行。数据字段、覆盖和中国占比未获验证。 |
| G. 国家统计契约及算法 | 设计完成 | 提供数据集、分类、口径、测量值、覆盖、来源及许可契约，定义可复算指标及缺失门槛。 |
| H. 项目边界及后续计划 | 设计完成，定向回归通过 | 现有贸易接口按企业处理，建议用独立国家统计 Adapter。未改生产源码、既有测试或依赖锁文件。 |

## Git 与运行基线

- 仓库 `MCpaiqi/Recon-AI`。开工 `main`、`codex/recon-m3-3` 和 `codex/recon-m3-4-1` 的本地分支和实际远端均为 `67e6bd24dff69be79395942de10ee036b98ec64b`。工作树和暂存区均干净，工作目录为既有的 M3.4.1 独立工作树。
- 实际 Node.js `24.14.0`，报告配方 `market-report-v14`。读取仓库规则及历史验收交接记录。M3.3 的归档、市场报告 API、企业贸易功能与当前配置保持原有边界。
- 本轮 Git 差异仅含三份研究、统计契约和验收文档。运行入口、计划、回执和响应仅留在仓库外。

## 真实预览与核验

本轮授权固定为官方 HTTPS 预览入口 `https://comtradeapi.un.org/public/v1/preview/C/A/HS`。`C` 为货物、`A` 为年度、`HS` 为请求分类。全组使用 `period=2024`、`cmdCode=732410`、`flowCode=M`。选择 2024 是采用一个完整的历史日历年度。实际发布时间和可用年份仍待核。报告国与伙伴参数查阅官方参考表后逐项固定。 [接口说明](https://comtrade.un.org/en/api-docs) [代码表](https://comtrade.un.org/en/reference-tables) [联合国 M49](https://unstats.un.org/unsd/methodology/m49/overview/)

- 运行 ID `c6c6827f-57f2-4822-b3a8-8d4c86f81fff`
- 计划文件 `plan.json` SHA-256 `5da31c2e4a46eb6498533a297f996054db6fa114816312f16faf574fd9fefc99`
- 回执文件 `receipt.json` SHA-256 `95a2f318aa24de1984945389179255fdcb6333ef6959c4f259bcc829236690a7`
- 隔离目录 `%LOCALAPPDATA%/Recon-AI/trade-preview/m3-4-1-2026-12-05`。仓库外 `preview.mjs` 复用现有操作截止时间和原子写入工具。目录保留执行锁和逐次预留 `execution-claim.json`、`reservation-1.json`、`reservation-2.json`，两份原响应及脱敏字段检查记录。原始字节保留供本机内部复核。

| 序号及请求范围 | 预留时间（2026-12-05 香港） | HTTP、耗时、响应大小 | JSON 审核与结果 |
| --- | --- | --- | --- |
| 1. 越南 World `reporterCode=704&partnerCode=0` | 23:54:25.313 | 200，1000 ms，58 B | JSON 有效，`elapsedTime`、`count`、`data`、`error`。`count=0`，`data=[]`，无业务错误。结果为 `no_records`，原因 `unknown`。 |
| 2. 越南中国 `reporterCode=704&partnerCode=156` | 23:54:27.376 | 429，841 ms，83 B | JSON 有效，`statusCode`、`message`。限流 `rate_limited`，无记录数及行。 |
| 3. 沙特 World `reporterCode=682&partnerCode=0` | 无 | 未发请求 | `not_run`，第二项限流后停止。 |
| 4. 沙特中国 `reporterCode=682&partnerCode=156` | 无 | 未发请求 | `not_run`，第二项限流后停止。 |

两次真实发送前均已按执行顺序持久化预留，首项完成至第二项预留间隔 1059 ms。回执主动总时间为 2910 ms。预算为串行最多 4 次，每次 15 秒和 2 MiB、全轮 60 秒。请求未附身份信息或凭据，使用 HTTPS 和 TLS 校验，重试、重定向、镜像切换、付费请求及批量数据下载均为 0。响应未声明压缩编码；首项内容类型为 `application/json; charset=utf-8`，第二项为 `application/json`。

| 原始响应文件 | 原始字节 SHA-256 |
| --- | --- |
| `vn-world.response` | `521c3442c33af89e73ffef06a0e06631bf52944cd98740a2e527c04641939e08` |
| `vn-cn.response` | `65049875866f91abb6665c2bef2b3f0f71214157ea396dad40c48d4d0b23f0ae` |

离线 `verify` 对原计划哈希、落盘回执、两条预留及原始响应校验通过，返回 `requestCount=2`、`state=stopped`。官方资料查阅单独记录在数据源研究中。真实搜索 Provider、商业抓页、模型、市场研究 POST 全部为 0，其他贸易数据请求为 0。

### 响应字段与缺失值

| 核验范围 | 本轮证据 |
| --- | --- |
| 实际报告国、伙伴、年份、商品代码、贸易流向 | 两份响应均无统计行。请求参数已核实，返回行实际口径未验证。 |
| `classificationCode`、`isOriginalClassification`、`partner2Code`、海关、运输及贸易统计制度 | 无字段值，无法确定实际分类、原始或转换、第二伙伴、海关、运输聚合。 |
| `primaryValue`、`cifvalue`、`fobvalue`、币种和估值 | 无字段值。 |
| `qty`、数量单位、`netWgt`、数量和重量估算、汇总及上报标志 | 无字段值。 |
| 发布与覆盖 | World 预览接口接受查询并返回空集。无法区分未发布、切片缺失、覆盖限制、访问限制或其他原因。中国伙伴仅证实限流。沙特未请求。 |

越南和沙特的中国伙伴占比均为 `not_calculable`。没有同口径的正数 World 分母和有效中国伙伴分子。零条记录不能作为零进口额或真实零值证据。单个年度窗口不产生趋势。即使后续取得完整行，结果仍限定在该 HS 商品篮子的官方进口统计。

## 验证与历史保护

| 检查 | 结果 |
| --- | --- |
| 仓库定向回归 | 实际 Node.js `24.14.0` 执行贸易 Provider、归一化、聚合、证据、国家 HS、HS 分类、市场报告模型与合成共 8 个入口。122 通过，0 失败，0 跳过。 |
| 企业接口离线复现 | 缺 Key 时零传输。缺失总量被现有企业接口映射为 0，本地截断可使 `hasMore=false`；汇总行缺进口商被拒，不同伙伴角色可能进入同一企业国家集合，跨 Provider 重复保留。仅据此设计独立国别接口。 |
| 预览入口离线检查 | 8 项断言通过，覆盖空响应、业务错误、限流、畸形数据、范围、记录计数、超限及数值原表示。真实档案另行只读校验。 |
| 全量与浏览器 | 沿用已合并 M3.3 的 648 项全量记录，本轮未重跑 `npm test`、Node.js 18 或 Chromium。生产、正式测试入口、UI 和依赖均未改动。 |

开工与收尾对照以下保护对象，逐项重算文件 SHA-256 并比对路径、大小及历史基线。当前 API 配置仅在本机比对，未输出值。

| 保护对象 | 路径及哈希结果 |
| --- | --- |
| 第一轮市场验收 | 24 个文件、42 个路径一致。 |
| R3.2 正式市场验收 | 19 个文件、27 个路径一致，含 3 份报告。 |
| 双轮模型预检与原工作区 | 12 个正式预检文件及原工作区 64 个受保护文件均一致。上述历史清单摘要 `1f2e77e56bc8c55d7b1d609b008a4a78a13205a56b4a89b6e32229ed618783c1`。 |
| R4.2 来源诊断 | 239 个文件和 280 个路径一致，包含四份真实 HTML。清单摘要 `9edaa89c51dbbefb4cc1d25db7e43ac249cb64ac089af55d299aa8b579278f1d`。 |
| R4.3 真实独立合成 | 18 个文件、18 个路径一致。清单摘要 `b755d58aa1518984075e48a168e036d6a76689cfd58814d5c27fdbf313b6427f`。 |

## 结果状态与审查边界

| 维度 | 状态 |
| --- | --- |
| `engineeringVerification` | `verified`，范围为本轮文档、离线检查与预览审计。 |
| `tradeDataPreviewVerification` | `blocked_no_usable_data`。 |
| `sourceAudit` | 已核查官方能力、分类及许可资料。两国统计行、具体发布期及对外许可待核。 |
| `remoteSynthesisVerification` | 历史 R4.3 冻结证据 v13 独立合成 `verified`。 |
| `remoteModelVerification` | 历史 R3.2 完整市场业务 `failed`，v14 完整在线市场业务 `not_verified`。 |
| `demoQualification` | `not_qualified`。 |
| `humanConfirmation` | `pending`。 |

建议审查后在独立 `src/market-statistics` 模块先实现 UN Comtrade 注册免费档的离线 Adapter 和准确性门槛。下一次真实取数应单独确认申请与调用授权、发布元数据、具体查询口径及可用配额，优先验证同年 World 和中国伙伴，国家统计局来源用于补充及核对。统计源覆盖、许可和数值有效性尚未闭环。M3.4.2 尚未实施。
