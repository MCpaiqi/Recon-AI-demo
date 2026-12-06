# Recon-AI M3.3-R4.1 证据 ID 合成与失败诊断验收

2026-12-05（香港时间）。ID 引用式模型合成和失败诊断通过离线及回环验收。本轮真实搜索、抓页、模型调用和市场研究 POST 均为 **0**。R3.2 真实业务 `remoteModelVerification=failed`，双市场 `demoQualification=not_qualified`，`humanConfirmation=pending`。

## A 基线与隔离

在既有任务工作树重新 fetch。`codex/recon-m3-3` 的本地、远端跟踪和实际 GitHub 分支起点均为 `49969b7cf9bb1e99b976a8fb3de401d5a0619b35`，工作树及暂存区干净。使用无生产 dotenv 的测试工作树、临时目录和本机回环。用户 `gpt-6.1-sol` 配置文件的 SHA-256 与已验证值一致。R3.2 的新旧报告、收据及来源索引仍按原路径保存。

## B 旧合成契约诊断

旧 `modelInput` 投影包含字段、值、逐条引文及完整数值口径。模型必须将事实投影原样复制到 `facts`，`selectCandidate` 用 `isDeepStrictEqual` 核对。摘要和分析引用首个证据 ID，`uncertainties` 和 `nextSteps` 还要与输入的规则跟进项匹配。桩候选结构或语义任一处分歧时整个候选拒绝，Provider 只记录 `model_candidate_rejected`。

在隔离的已审查提交副本中，使用两种 Node.js 实际版本运行旧 `accepts`。原样复制对照进入 `openai`；逐项只改一个条件时，原文标点、引文文字、缺失数值元数据、投影多余字段、未知证据 ID、无效摘要范围、分析语义不符、无效不确定性和无效后续建议共 **9 项**均进入 `local_fallback`。这些是旧契约可重复触发的拒绝路径。R3.2 的 SA 原报告和收据仅记录两个协议返回 HTTP 200 及笼统拒绝。原候选响应未归档，两次真实拒绝的具体条件仍未知。

## C–D ID 协议与原始事实保护

| 边界 | 旧协议 | v12 |
| --- | --- | --- |
| 模型输入 | 原观察投影、证据和可复制跟进条目 | 产品与目标市场；有界的 `factId`、状态、适用性、原文引文、数值口径、采集及发布时间、发布者和来源归属；分析规则写在指令中 |
| 模型输出 | 复制 `facts`、摘要证据 ID、分析证据 ID、跟进项及不确定性 | 固定三字段 `selectedFactIds`、`summaryFactIds`、`analysis`。分析只收 `kind` 和 `factIds` |
| 服务端 | 查找完整投影并验证引用 | 在本次实际送给模型的候选 ID 集内解析排序、摘要和分析，再从原集合组装所有事实、引文、口径、归属、证据及冲突。跟进和不确定性继续由规则推导 |
| 资源 | 最多 60 条证据，提示总长最多 50,000 个 UTF-16 代码单元 | 沿用同样上限。Responses 维持 2,500 输出 token 设置，Chat 沿用原协议参数。截取后的事实保留在报告，模型无法引用未送出的 ID |

原网页内容只进入 JSON 数据区。模型可以改变展示顺序和摘要取舍，可在 `source_scope`、`verify_snippet`、`reconcile_conflict` 内作有限选择。摘要最多三条、仅限目标国家和产品的非冲突事实；输入存在受支持目标正文时，摘要须含至少一条。仅有合法 ID 且无有效摘要或有依据的分析，仍会拒绝。摘要与分析只能引用选中事实，重复引用按各列表核验。冲突分析要求同口径有真实不同读数，摘要复查只接受搜索摘要事实。报告级别、独立来源和事实仍由存档证据决定。

v12 输出不携带模型自由撰写的量值或商业结论。模板分析表达证据范围、摘要待复查或现有冲突，模型贡献限于事实选择、排序及决定展示哪些分析。它没有补齐任何市场规模、份额、价格、销量、进出口或趋势数据。

## E 拒绝原因与执行诊断

| 诊断码 | 触发条件 |
| --- | --- |
| `INVALID_OUTPUT_SHAPE` | 非法顶层、额外字段、选择数组含对象或无效 ID 格式、分析条目含额外字段，或内部校验返回未知结果 |
| `UNKNOWN_FACT_ID` | 选择或摘要引用未出现在本次候选集的 ID，包括跨报告或截取掉的事实 |
| `DUPLICATE_FACT_ID` | 同一选择、摘要或分析引用列表重复使用一个 ID |
| `EMPTY_SELECTION` | 选择数组为空 |
| `INVALID_SUMMARY_SCOPE` | 摘要超过三条、引用未选择事实、非目标或冲突事实、重复原文，或漏掉应有的有效摘要及支持正文 |
| `INVALID_ANALYSIS_KIND` | 分析类型不受支持或重复 |
| `INVALID_ANALYSIS_REFERENCE` | 分析缺少引用、ID 格式不合法，或引用不在本次选择中 |
| `INVALID_ANALYSIS_SEMANTICS` | 分析与证据类型／冲突口径不符，或没有有效摘要和有依据的分析 |

市场合成使用 Provider 的显式校验入口。模型文本仅解析一个 JSON 值。附带解释文字或围栏的文本不能通过；合法 JSON 的错误结构进入业务拒绝。v12 每次模型尝试保留协议、HTTP 状态、时间和原有安全原因码，另存 `validation.json`（`not_run`、`invalid`、`parsed`）、`validation.business`（`not_run`、`accepted`、`rejected`）及允许列表内的 `rejectionCode`。HTTP 200 的业务拒绝仍是 `model_candidate_rejected`，Provider 状态为 `candidate_rejected`。JSON 无法解析或缺少可解析候选仍为 `model_invalid_json`。传输失败、非成功 HTTP、上游业务失败、未完成响应及取消的既有路径保留。终止信号早于校验结果提交时，回执标记校验未完成。

旧模块仍用原 `accepts` 回调和回执，沿用原解析及状态。模型输出、任意字段名、异常正文和鉴权值均不进新增诊断。非法原因只会映射为允许的固定码。

## F 真实 SA 存档隔离回放

只读读取正式 SA 报告 `af661d4e-c3cf-403c-96cb-fe5a4de73f53`。先核对两份 VN 与一份 SA 的 SHA-256，再复制到临时存储并按原 ID 完整读取。该入口需显式传入正式存档目录，模型 Provider 绑定本机替身并拒绝其他地址。没有搜索、抓页或市场研究调用。

| 回放 | 实际结果 |
| --- | --- |
| 01 合法 ID，选择原事实子集 | Responses HTTP 200；业务接受；所有原始事实保留 |
| 02 未知 ID | `UNKNOWN_FACT_ID` |
| 03 重复 ID | `DUPLICATE_FACT_ID` |
| 04 非目标市场摘要 | `INVALID_SUMMARY_SCOPE`。原 SA 的三条事实均为目标范围，负例单独在临时副本添加范围反例 |
| 05 错误分析类型 | `INVALID_ANALYSIS_KIND` |
| 06 用正文去验证搜索摘要 | `INVALID_ANALYSIS_SEMANTICS` |
| 07 试图改原文 | `INVALID_OUTPUT_SHAPE` |
| 08 试图新造数字事实 | `INVALID_OUTPUT_SHAPE` |
| 09 Responses 业务拒绝后备用成功 | Responses HTTP 200、`UNKNOWN_FACT_ID`；Chat HTTP 200、`accepted`，恰好两次本机尝试 |
| 10 双协议非法候选 | 两次 HTTP 200，各记录 `UNKNOWN_FACT_ID`、`INVALID_ANALYSIS_SEMANTICS`，保留 `local_fallback` |

两种 Node.js 的 10 个子场景均通过。真实 SA 的原始事实保持 3 条（2 supported、1 inferred）、0 个合格独立正文来源组、0 个数值事实，仍为 `partial`。两种生成路径均核对了事实值、原文引用、证据、来源对象及原报告字节。回环测试还覆盖 0／1／2 次模型尝试上限、HTTP 410 双协议停采、取消、共享截止时间、鉴权和零额度缓存。真实业务成功次数仍为 0。

## G v12 配方与历史保护

`market-report-v12` 使用新的输入哈希，首次报告单独为版本 1。刷新只接同一 v12 缓存作用域里的最近前驱。保持 v11 的语言、来源、目录及排名规则，新增诊断严格校验只用于 v12。v1–v11 旧报告沿原配方精确读取，无迁移。回归包括 v1/v2 冻结样本、v3–v10 精确 GET、由升级前代码生成的 v11 冻结样本、重启后的回读，以及同输入 v12 的缓存和刷新。真实 v11 三份报告在复制目录按原 ID 精确读取，原文件字节未变化。

| 审核对象 | SHA-256 |
| --- | --- |
| 开工／收尾保护清单 | `1f2e77e56bc8c55d7b1d609b008a4a78a13205a56b4a89b6e32229ed618783c1` |
| R3.2 VN v1 | `c5ede9b8ece56ed41daa569a4f6802dbcbd3e012dac0e6f18a4c6c6dc7c1d285` |
| R3.2 SA v1 | `8198cd5a7b8703353609a581a7bbaeae565f0fc5ec1afd7f6c91c02871acc3a4` |
| R3.2 VN v2 | `0745547daf1b795d06da4db7384890384bcd2e08b31b34652376ce44bea37257` |

清单前后一致。覆盖首轮市场验收 24 文件／42 路径、R3.2 19 文件／27 路径、两份模型预检共 12 文件及 64 个原工作区受保护路径。原工作区 `codex/recon-m3-1` 保持干净。日志、保护清单及旧契约离线复现保存在仓库外 `%LOCALAPPDATA%\Recon-AI\m3-3-r4-1-verification`。Git 中的历史测试样本来自固定离线数据。

## H 回归与交付

| 检查 | 实测 |
| --- | --- |
| 全量 `npm test` | Node.js 24.14.0，**620 通过、0 失败**，包含原 600 项的回归覆盖 |
| Node.js 24.14.0 定向 | Provider 9、合成 21、报告校验 11、HTTP 历史 18、验收工具 30 项通过，另有真实存档回放 10 个子场景 |
| 实际 Node.js 18.0.0 定向 | 同一组入口退出 0。Provider 9、合成 21、报告校验 11、HTTP 历史 18；验收工具 18 个顶层与 12 个子场景；真实存档回放 10 个子场景 |
| Chromium 市场回归 | 真 Chromium 156.0.8078.4，10 组通过。覆盖 1440px、390px、1560px 的报告投影、引用、新配方与历史回读 |
| 调用与源码范围 | 真实搜索、抓页、模型和市场研究 POST 皆为 0。生产 UI 与依赖锁文件哈希保持一致 |

变更集中在市场合成、Provider 的显式候选校验、配方／回读兼容和测试。原模型配置及生产业务额度继续沿用。回执保留旧市场验收事实。工作分支推进到 R4.1，等待独立代码审查。

## R4.2 待授权的定向来源诊断

| R3.2 已保存信号 | 分类及诊断任务 |
| --- | --- |
| VN Carysil 的 `doc_29` 题摘出现进口分销，正文片段只有菜单和联络上下文 | 正文提取，待核对完整局部供销段落、材质与市场语义。保留题摘线索状态 |
| VN Yellow Pages 的 `doc_17` 只保存目录页头部 | 正文提取与目录布局，检查正文边界及条目，平台名和供应记录分开 |
| VN Metric.vn 的 `doc_7` 只保存文档声明 | 正文提取，可读主体未出现；无法从现有存档判断渲染、授权或其他原因 |
| VN Verified Market Reports 的 `doc_13` 把全球研究栏目写入目录 | 目录识别和地域适用性，全球栏目及汇总摘要均未当作 VN 产品或统计事实 |
| SA Ekuep 的 `doc_13` 返回 200，正文超限 | HTTP 可达性与读取上限，记录成功状态及正文失败，未取得有效正文 |
| VN SBDI 的 `doc_12` 返回 200，内容为不支持的 PDF | 内容类型限制，保留题摘线索 |
| SA 食品减损页 `doc_8` 排序因官方域名获加分，实际重置连接 | 搜索相关性与 HTTP 传输分别登记。题摘已经显示产品错配，待核查来源分数是否盖过产品信号 |
| SA Jawdah 的 `doc_1` 保存供应引文及表格转载说明 | 原始来源归属，核查发布主体、转载指代和相邻语境。现有片段不计独立来源 |
| SA Matrix 的 `doc_3` 转述 Hinox，原始出处未保存 | 来源链与事实识别，核查原始归属和明确的供销覆盖。现有引文只支持二手定位 |

列表基于已保存报告与 `search-quality-audit.json`。排查顺序从候选是否相关、HTTP 和内容类型是否可读、原始段落是否被保存，到对应句式是否合格及原始来源能否归组。各步骤保留各自结果。完整 HTML 未归档，无法据此判定正文缺失的原因。

独立审核额度提案为**总计最多 4 次 HTTP 页面传输**。每一跳重定向、失败或超时均占额度。按序用现有安全抓取边界访问下列已知目标，同主机并发 1，禁止自动重试。只有必要且仍有额度时访问 Hinox。对 403、付费墙、不支持的内容或安全限制记录结果并停止使用该路径。分别保留最终 URL、状态、内容边界、模板与有效段落差异、原文短引、限定和归属。搜索、模型调用和市场研究 POST 的拟议额度为 0。

1. Carysil，核对越南供销正文。 [保存的原始 URL](https://carysil.vn/blogs/goc-bao-chi/nha-nhap-khau-va-phan-phoi-chinh-hang-chau-rua-chen-da-granite-va-inox-tu-carysil)
2. Jawdah，核对供应语境、发布主体和转载边界。 [保存的原始 URL](https://jawdah.sa/en/products/sanitary-ware-drainage/sinks/)
3. Matrix，核对 Hinox 句子与原始引用链。 [保存的原始 URL](https://matrixsinks.com/top-kitchen-sink-suppliers-in-saudi-arabia/)
4. Hinox，在需要补核原始厂商信息且额度允许时访问已保存入口。 [保存的原始 URL](https://hinox.sa.com/en/)

实际访问需独立授权。本轮已执行访问为 0，停在 M3.3-R4.1。
