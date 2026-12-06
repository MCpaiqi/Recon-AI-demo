# Recon-AI M3.3-R4.3 真实业务模型最小验证

2026-12-05（HKT）。生产市场合成入口使用同一份冻结的沙特证据完成 **1 次真实 Responses 请求**。返回 HTTP 200，生产 JSON 解析和业务候选校验均通过，模型模式为 `openai`。报告保持 `partial`，保留 2 条原始事实和 1 个独立正文来源组。

| 维度 | 结论 |
| --- | --- |
| `remoteSynthesisVerification` | `verified`，真实 Provider 与冻结证据的生产 ID 合成 |
| `remoteModelVerification` | R3.2 完整市场业务历史仍为 `failed`。本次独立合成 `verified`，范围限于冻结 SA 证据 |
| `demoQualification` | `not_qualified` |
| `humanConfirmation` | `pending` |

## 基线、授权与冻结

开工前重新 fetch。任务分支 `codex/recon-m3-3` 本地 HEAD、跟踪引用和 GitHub HEAD 均为 `fe81e8f2a97a652c7367090ccdc975cbc07c7283`，工作树和暂存区干净。代码树指纹为 `07f5e8bb9b2f03d9c95b2265ac5712ee615e59a6`。使用 Node.js 24.14.0。在原配置文件及 dotenv 优先级下加载同一 `gpt-6.1-sol`、`xhigh`，与正式最小预检的脱敏配置及加载来源指纹相符。端点使用 HTTPS、TLS 证书校验开启，无环境测试注入。全程未修改生产或测试源码。

| 绑定项 | 值 |
| --- | --- |
| 规范目录 | `%LOCALAPPDATA%\Recon-AI\model-business-acceptance\m3-3-r4-3-2026-12-05` |
| R4.3 运行 ID | `00d28bc1-39ca-4a86-8421-778e59424286` |
| 计划 SHA-256 | `3adb1f3637ae656f320eeca60b77e165166e7ae6e929a3fa3ba1ae358e617e69` |
| 端点指纹 | `e0db3af1f84d14264598941e25d4b73bd65971de645c97a4df6b2dbf4c1d5cc5` |
| 冻结输入 SHA-256 | `e7d3beaa107d6b6eee24245cee6adb66fa708603ffcc2903a06b77b8e9e1dab7` |
| 生产序列化请求 SHA-256 | `5330c360b7bd2f7a5fc354e1966b96f6cced7a7636edd45cca24dad41335aec5`，3,180 字节 |
| 隔离执行脚本 SHA-256 | `b83c8eba3012d6ca8cbc10c15780a58868ce3de6cf50829c18472af93e6c796e` |
| 请求边界 | Responses 1，Chat Completions 0，真实搜索／抓页／市场研究 POST 各 0 |
| 生效参数 | `maxModelRequests=1`，`max_output_tokens=2500`，单次请求和模型阶段截止均为 60,000 ms。禁止跟随重定向及重试 |

研究输入为不锈钢厨房水槽、SA、当前公开资料。通过 v13 生产采集和事实构建入口离线重放已归档的 HTML，固定内存响应计量为 6 次模拟搜索、3 次模拟页面获取。专用模型阶段的搜索和抓页预算为 0。保存的草稿以 `fixture` 标识离线采集，模型执行记录和回执标识本次真实传输。

| 档案 | 已核对标识与 SHA-256 |
| --- | --- |
| R4.2 诊断回执 | `85f7377b-e8a2-439f-bbed-3f9465dbc75c`，`59b95759e4cb9cd9641612fdece9bbf717629bedd28cd38b675c81ac1842262f` |
| Jawdah HTML | `a2211e3b30d917ad394acb4d99666d47e9b32eae7171a5e286956db13f87d32d` |
| Matrix HTML | `090e78128127a410930b6ae0080195a4793f1351aad8c4ea2c1529695bac9d43` |
| Hinox HTML | `0e3588659dcaf63461a2382a73a87919c23f792d1b51cfb6d822c491da0d5ff2` |

冻结了完整 acquisition、事实 ID、引文、来源及国家和产品适用性。Jawdah 的明确沙特供货正文为 `fact_ev_7016b795-987a-4e10-9691-ffbb8dac376a`。Matrix 的 `fact_ev_d15e393e-8174-4a17-a328-fb233bd1068b` 保持为 Hinox 二手转述，原始来源和链接未知。Hinox 首页保留目录线索，制造自述未被升级为沙特销售事实。输入无数值事实，只计 Jawdah 一个合格独立来源组。

## 真实执行、业务校验与回执

准备阶段在断开远程传输的情况下记录生产请求结构。正式运行以同一输入再次调用 `synthesizeMarketEvidence` 和 `OpenAIJsonProvider`，按字节核对请求体，未增删模型候选、引文或提示内容。计划和零请求状态先落盘，正式发送前独占认领并持久预留唯一额度，记录绑定模型、请求哈希和协议。实际传输使用生产请求及原生 `fetch`，只读取回执所需的安全标量。生产严格 JSON 和候选校验负责最终判定。

| 核验项 | 实测 |
| --- | --- |
| 请求次数 | 1 次 Responses。Chat、重试、重定向均为 0 |
| HTTP／耗时 | 200，模型尝试 11,704 ms。HKT 21:48:30.773 至 21:48:42.477 |
| `validation.json` | `parsed` |
| `validation.business` | `accepted` |
| `validation.rejectionCode` | `null` |
| 最终 `modelMode` | `openai` |
| 摘要 | 引用冻结的两条目标范围观察，包含 Jawdah 支持的供货正文 |
| 分析 | 一条 `source_scope`，引用本次选中的两条事实。规则从原事实构造分析，Matrix 的出处限制保留 |
| 事实与来源保护 | 按 ID 深度比对全部事实对象，引文、证据记录、来源文档及归属一致。2 条事实、0 条数值、1 个合格来源组，仍为 `partial` |
| Provider 用量 | 输入 4,879，输出 430（其中推理 253），合计 5,309 tokens，缓存输入 0。费用 `unknown` |

事后只读校验计划与运行 ID、认领文件、预留、请求及草稿哈希，再以生产报告校验器验证草稿。最终回执 SHA-256 为 `cff28314672efd586a7820d9f77171bf1b7ce0514012e90e0c5734703b616364`，认领文件为 `d600574bd4a912397e624a38bf80c45f7f0f7f1d4563d53df191775e368f4c6c`，草稿为 `f4b8cf4c277443a0ed450a84e4605b89fb2ea3220a474c22369e00dd293ddd5b`。原始请求、冻结证据、隔离脚本、回执及草稿留在仓库外，草稿未写入生产 live 报告缓存。凭据、响应正文和完整环境未进入回执或提交。

## 离线归属反例

用两个不同的本地内存页面分别声明发布者 `First Trade Journal`、`Second Industry Notes`。正文分别为：

> Hinox supplies stainless steel kitchen sinks in Saudi Arabia.

> Hinox sells stainless steel kitchen sinks in Saudi Arabia through local distributors.

两页均未标明原始数据、原始链接或独立调查依据。当前 v13 都将其标为 `first_party`，并将各自刊载者写入 `subject` 和 `originalSource`，产生 **2 个合格独立正文来源组**，离线报告升为 `complete`。仅移除两个发布者声明的对照保留相同事实，合格组为 **0**，报告为 `partial`。

根因为 `scopedEvidenceAttribution` 的 `hasExplicitPublisher` 可以跳过事实语句本身与发布者的第一方关联检查，两个不同刊载者因此在 `scopedSourceIdentity` 中各自获得合格原始来源。最小修复方向是让发布者标签只证明刊载主体，在明确语句主体为其他公司、原始依据缺失时保留未确认归属。已证实的第一方同名业务披露及安全、明确的原始链接继续单独判断。应以这两条句子和 Jawdah 正向样本作回归，并在下一次正式演示资格判断前处理。本次保持审查过的生产代码。

## 回归与历史保护

| 检查 | 实测 |
| --- | --- |
| Node.js 24.14.0 定向 | 59／59 通过。覆盖合成、Provider、报告校验与历史精确回读 |
| R4.2 HTML 离线重放 | 1／1 通过，核对归档四页及 v12→v13 的证据和来源差异 |
| R4.1 opt-in 存档合成，当前 v13 直接运行 | 1 通过、10 失败（9 个子场景及父项）。旧测试把 v11 采集对象直接交给当前草稿构建器，生成的 v13 草稿缺少 `evidenceContext.table` 等 v13 上下文。原存档精确读取通过。 |
| 同一 opt-in 测试，使用冻结 v12 源码 | 11／11 通过，含 10 个子场景。验证原 R4.1 合成协议及其历史样本 |
| 六份正式市场报告 | 三份 v9 和三份 v11 均经当前仓储按 ID 精确读回，字节一致 |
| 全量与浏览器 | 本次仓库改动仅文档，未重跑 `npm test`、Node.js 18 或 Chromium。沿用 R4.2 的 638 项全量结果及其浏览器记录。 |

保护清单开工和收尾一致，SHA-256 为 `1f2e77e56bc8c55d7b1d609b008a4a78a13205a56b4a89b6e32229ed618783c1`，覆盖首轮市场收据及文件 24 个、R3.2 19 个、两轮模型预检 12 个、原工作区 64 个受保护路径。R4.2 诊断目录另核对 239 个文件和共 280 个路径，包含四份原 HTML、回执、日志和冻结回放树，前后清单 SHA-256 均为 `9edaa89c51dbbefb4cc1d25db7e43ac249cb64ac089af55d299aa8b579278f1d`。当前 API 配置文件哈希一致，原工作区保持干净。

## 剩余缺口及建议

本轮证明了当前配置能完成一次真实的生产 v13 ID 合成。双市场在线采集质量、越南目标市场供销证据、沙特第二个可核查的独立来源、跨来源归属风险仍未解决。建议在 R4.3 独立审查后结束通用网页集中优化，把增量工作转到 M3.4 的可核验来源与有界采集。正式演示前先修复显式发布者误计，保留 Ekuep 正文超限、SBDI PDF 和未核转载链为独立缺口。旧 opt-in 测试继续在冻结 v12 源码下运行，若需要在当前分支运行，可用重新采集构造出的 v13 证据夹具单独覆盖。

仓库只提交本验收记录。停止在 R4.3，等待独立审查。 [任务分支差异](https://github.com/MCpaiqi/Recon-AI/compare/fe81e8f2a97a652c7367090ccdc975cbc07c7283...codex/recon-m3-3)
