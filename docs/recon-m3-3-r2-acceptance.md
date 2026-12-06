# Recon-AI M3.3-R2 模型 Provider 独立预检验收

2026-12-05（香港时间）。**当前配置的 `gpt-6.1-sol` 已通过 Responses 最小远程预检**。上一轮两种协议均返回 HTTP 410，停因 `MODEL_ENDPOINT_GONE`，具体上游原因仍未知。

| 验收维度 | 本轮状态 |
| --- | --- |
| `engineeringVerification` | `verified`，依据定向、回归及本机回环结果 |
| `remoteModelVerification` | 当前配置 `verified`（Responses）；上一轮 `failed`（双 HTTP 410） |
| `sourceAudit` | 沿用市场验收的 `reviewed_with_gaps`，本次新增来源审阅 0 |
| `demoQualification` | `not_qualified`，沿用真实市场验收证据 |
| `humanConfirmation` | `pending` |

## 当前配置的正式模型预检

用户单独授权基于当前配置的计划，执行代码为 `1b5c2d409e2e7a36e3fc81db85527bcd979b6095`，运行时为 Node.js 24.14.0。发送前以 `verify-only` 核对原计划摘要、运行 ID、输出目录和物理目录身份。回执为 `prepared`，预留为 0。有效模型为 `gpt-6.1-sol`，推理强度为 `xhigh`，HTTPS 端点指纹与计划一致，TLS 证书校验开启。

| 绑定项 | 值 |
| --- | --- |
| 运行 ID | `98c8a773-3f03-4de7-a674-351877ce99e7` |
| 计划 SHA-256 | `35264dc8a13c0917d9687310428962eb63af2edf9ec24ee2b94974f31cc8afec` |
| 探测目录 | `%LOCALAPPDATA%\Recon-AI\model-preflight\m3-3-r2-2026-12-05-current-baseline` |
| 请求上限 | Responses 一次。仅 Responses 明确返回 HTTP 410 时，允许一次 Chat Completions。最多两次。 |
| 资源限制 | 每次最多 512 输出 token、20 秒和 64 KiB 响应，总主动时间最多 40 秒。禁止重定向和自动重试。 |

香港时间 16:07:07.987 开始，16:07:10.625 完成。Responses 的唯一一次真实请求返回 **HTTP 200**，耗时 **2,614 ms**。协议包络、完成状态和精确 JSON 对象 `{"ok":true}` 均通过校验。Chat Completions 未触发，无对应预留。总流程耗时 **2,638 ms**。收据状态为 `complete`，`remoteModelVerification=verified`，协议为 `responses`。实际 token 用量与费用均为 `unknown`。本次执行的真实搜索、网页抓取和市场研究 POST 均为 **0**。

结束后以同一运行 ID 和计划摘要执行 `verify-only`，退出码为 0。计划、授权、单次发送预留、对应结果和总回执共 5 个文件，SHA-256 在回读前后一致。总回执 SHA-256 为 `e94dc2c59f47f852aff736519ebcfe5f29a2ee065c3aec66b95557980592bae4`。本次文档补录再次只读核验了两轮回执，新增模型请求和市场研究各 0 次。

## 上一轮正式模型预检

执行前重新 fetch。任务分支 `codex/recon-m3-3` 的本地 HEAD、远端跟踪引用和 GitHub 分支均为已审查的 `dbfdaacdd4ebc126adce3867c2bfc26257065c9e`，工作树与暂存区干净。使用 Node.js 24.14.0 和准备阶段的 dotenv 配置来源及优先级。运行 ID、原计划 SHA-256、规范输出目录和物理目录身份均与授权绑定相符。`verify-only` 回执为 `prepared`，预留数为 0，尚无授权或执行记录。独立本地检查确认模型、推理强度和端点指纹与原计划及历史市场验收的非敏感配置相符。真实端点为 HTTPS，证书校验开启，未启用测试注入。历史记录只支持比较密钥存在性。

正式执行使用原计划的 `live` 入口和 `--allow-chat`，于香港时间 15:08:21.323 启动，15:08:23.128 结束。实际模型 HTTP 请求共 **2 次**，请求计时合计 **1,740 ms**，从授权落盘到收尾共 **1,805 ms**。真实搜索、网页抓取和市场研究 POST 均为 **0**。

| 顺序 | 协议 | 状态 | HTTP | 耗时 | 精确 JSON |
| --- | --- | --- | --- | --- | --- |
| 1 | Responses | `endpoint_gone` | 410 | 1,052 ms | 未取得 `{"ok":true}` |
| 2 | Chat Completions | `endpoint_gone` | 410 | 688 ms | 未取得 `{"ok":true}` |

Responses 的明确 HTTP 410 触发了唯一一次 Chat Completions 备用请求。两次返回后工具状态为 `stopped`，原因 `MODEL_ENDPOINT_GONE`，远程模型验证为 `failed`。两次探测各使用原计划的 512 token 输出上限。此次没有观察到能判定输出预算不足或参数不兼容的响应，两项仍未验证。两次实际 token 用量与费用均为 `unknown`。HTTP 410 记录了本次请求的实际状态，上游根因仍未知。

### 回执完整性

收尾以同一目录、运行 ID 和原计划摘要执行 `verify-only`。命令成功核对计划、授权、两份预留、两份结果和总回执的关联及顺序，并按 `stopped` 契约退出 2。授权记录确认 `allowChat=true`、`maxPosts=2` 和执行代码 SHA。两份预留均在对应发送前持久化，第二次预留晚于第一次完成。回读前后 7 个文件的 SHA-256 完全相同。

| 仓库外文件 | SHA-256 |
| --- | --- |
| `preflight-plan.json` | `994a2a28a0f6c519273d3d89ca02fd1be96c547945bffe6c4ad8a2151d0360b8` |
| `preflight-authorization.json` | `d1f5eac83b7df989c59ee4fa761bc7e9337963b5329aad2ea484c0013f96191a` |
| `preflight-attempt-1.json` | `bf04ff16268504d42c9ed86358f422b6693887e9ed37b76f449f06dc627c1abe` |
| `preflight-result-1.json` | `20da1bc9e60fa9fe8262a5fff95e57a3ddde68434a8b19512b7ea93d500532dc` |
| `preflight-attempt-2.json` | `1549fdde1003a61d4e911557ef87e596f6a906f68ccb3441bbcf8d4d9ca75eae` |
| `preflight-result-2.json` | `e7c0e62e4004cc5c3d00791c4a02d6ea75f762a974a3d6d909191d720c523f5d` |
| `preflight-receipt.json` | `ad92e2614dc5d8ebe9cf7b4b1de90425092695f439e6626740f794bcbe8ebf58` |

正式探测前后，历史市场验收目录的 24 个文件和共 42 条文件及目录记录与准备阶段清单一致，核对了路径、写入时间及文件 SHA-256。原工作区的 64 个受保护路径 SHA-256 一致，原工作区仍在 `codex/recon-m3-1` 且干净。本次提交范围仅含本验收文档，执行了收据回读与 Git 差异检查。全量 `npm test`、Node.js 双版本定向和 Chromium 未在本次文档更新中重跑，离线工程证据见下文。

## 准备阶段的 Git 与隔离

开工执行 `git fetch origin`，确认 `codex/recon-m3-3` 本地与远端完整 SHA 均为 `fd13b79c76c91ab1af49b361f703fcc045009588`，工作树和暂存区干净。沿用既有独立工作树。实现提交 `dac17f7210d86a4214d6657d0e8b2b11765c52b8` 已推送并核实远端同值。此验收记录单独提交，分支最终 SHA 在交接时再核实。[实现差异](https://github.com/MCpaiqi/Recon-AI/compare/fd13b79c76c91ab1af49b361f703fcc045009588...dac17f7210d86a4214d6657d0e8b2b11765c52b8)

正式市场验收目录开工与收尾各核对 **24 个文件**和目录清单的路径、写入时间及 SHA-256，三份历史报告和收据保持一致。市场计划 SHA-256 为 `a93541a91a1820b8e25146bed7eb7eb63d72fcafd7f6e3442b2dec0d6adecc0d`，历史收据为 `4189a2c7074306a91b03dbc38cbd4b08dceb8fb09f3075eb8654fa49a00f4bbc`。原工作区 `codex/recon-m3-1` 的 `.gitignore`、Git 本地排除和 `docx/` 等 **64 个受保护路径**哈希一致。完整性清单和测试日志位于仓库外 `%LOCALAPPDATA%\Recon-AI\m3-3-r2-verification`。

## 配置与旧故障

- 生产 `dotenv/config` 默认从调用进程的工作目录选 `.env`，支持 `DOTENV_CONFIG_PATH` 指定配置文件。环境值默认优先，`DOTENV_CONFIG_OVERRIDE` 按 dotenv 的选项行为生效，非空字符串 `false` 也启用覆盖。工具在新进程内复现优先级，支持 dotenv 的命令行覆盖选项，保留环境变量空值的含义。显式文件无法读、无效编码、加密 Vault 和测试注入会使计划阻塞。
- 模型地址依次使用 `OPENAI_BASE_URL`、`OPENAI_API_BASE`、生产默认值，移除结尾斜杠。模型及推理强度取同名配置或生产默认值。准备阶段只在本地校验地址格式、头字段合法性、配置存在性及安全标签。
- 准备阶段的任务工作树默认环境检查得到 `not_configured`。显式选用用户已有配置文件后，本地状态为 `configured_untested`，模型、推理强度和端点指纹均与上轮计划一致。历史只记录密钥存在性，密钥身份无从比较。正式执行沿用了原配置。
- 上轮 Responses 和 Chat Completions 各记录一次 `failed / model_http_error / 410`。旧回执没有证明模型下架、网关路由故障或服务商变更。此次原始 HTTP 结构验证只适用于独立探测。

## 独立工具与计划

工具入口为 `npm run acceptance:model-preflight -- --output "<绝对目录>"`，省略模式默认 `prepare`。它只做本地校验和计划持久化。`verify-only` 只读计划、授权与尝试收据，核对哈希、身份、协议顺序和状态。无需加载凭据或启动业务服务器。真实调用由单独的 `live` 模式处理，必须提供精确计划 SHA-256 和运行 ID；Chat 备用请求另须在同一授权中明确允许。

### 更换模型或端点后的独立预检

用户明确选用当前配置为新基线时，使用 `npm run acceptance:model-preflight -- prepare --current-config-baseline --output "<仓库外新目录>"` 生成新计划。计划保存模型、推理强度和端点指纹，`historicalConfig.status` 记为 `current_config`。真实端点须使用 HTTPS 并开启 TLS 证书校验。该选项仅用于 `prepare`，默认历史配置匹配规则和既有收据校验继续生效。后续真实执行以新运行 ID 和原计划 SHA-256 绑定单独授权，并重新核对当前有效配置。下表记录的是已完成的上一份正式计划。

| 计划字段 | 本轮实测或固定限制 |
| --- | --- |
| `preflightRunId` | `c5e6d0b9-5a27-4148-8dde-48621994090d` |
| `planSha256` | `994a2a28a0f6c519273d3d89ca02fd1be96c547945bffe6c4ad8a2151d0360b8` |
| 探测目录 | `%LOCALAPPDATA%\Recon-AI\model-preflight\m3-3-r2-2026-12-05` |
| 准备时的配置和授权 | `configured_untested`，历史配置匹配，密钥存在，`unapproved`，配置阻塞 0 |
| 请求上限 | Responses 至多 1 次。仅 Responses 明确返回 HTTP 410 且授权允许时试一次 Chat Completions。总上限 2。 |
| 资源限制 | 单次绝对超时 ≤20 秒，主动时间合计 ≤40 秒，成功响应读流最多 64 KiB，禁止重定向和自动重试。 |
| 请求内容 | 固定指令要求只输出 `{"ok":true}`，无业务数据。Responses 使用现有模型、推理强度、`max_output_tokens=512`。Chat 使用同一模型、`max_completion_tokens=512`，沿用生产 Chat 的无显式 reasoning 配置。 |
| 准备时的收据 | 请求预留 0，费用和远程用量未知。 |

独占授权记录防止并发启动，计划绑定规范目录、物理目录身份、代码指纹和两种请求体。授权凭证绑定运行 ID、计划摘要和备用范围。发送前先持久化预留，完成后独立保存结果供核验对照。写入失败、超时、疑似发送后连接丢失或取消会停止，已预留次数不可重发。CLI 和记录采用准出字段，密钥、Authorization、原始端点和失败正文保持在安全边界内。端点及配置来源只公开指纹。读取核验时应使用 `verify-only --plan-sha256 <原计划摘要>` 对照外部保存的摘要。计划未经签名，防重放依赖保留授权和预留文件。进程退出致文件状态不一致时，核验可能报告不完整状态，执行仍阻断。

路径使用生产 `OpenAIJsonProvider.apiUrl`。探测只提交一条固定 user 指令，生产请求还包含 system 文本和业务输入。探测的 Responses 输出上限固定为 512，生产由场景决定。探测的 Chat 多加 `max_completion_tokens`，生产 Chat 当前无这一参数。探测只接受完整的结构化协议响应和精确 JSON 对象，排除代码围栏、解释性文字、拒绝、缺少完成标记或额外字段。生产的宽松文本提取、60 秒模型操作超时和已有备用协议策略保持原样。探测使用独立的 20 秒限制、严格包络和 410 条件。

HTTP 410、鉴权或额度、网络错误、绝对超时、未确认、参数不兼容、截断、无效 JSON 和业务错误分别分类。HTTP 400 只支持本次探测参数的兼容性结论，没有解析失败正文以猜测具体字段。`incomplete`、`length` 等结果只说明本次输出未完成，预算保持 512，再次探测需单独授权。即使最小响应验证通过，完整市场报告生成仍待验证。

## 离线验收

| 组 | 实测覆盖 |
| --- | --- |
| A–B | 缺失与非法配置零传输。与实际 `dotenv/config` 子进程比较默认工作目录、显式路径、环境优先级及覆盖语义。 |
| C–F | Responses 成功一次；仅双重满足 410 和授权条件才使用 Chat。保存双 410，401、403、429 和重定向停止。 |
| G–H | HTTP 200 业务错误、严格 JSON、错误协议包络及截断归入各自状态。输出预算不足单独记录。 |
| I–J | 回环验证重定向不跟随、绝对超时、关闭传输，以及边读边限制响应体。 |
| K | 计划和回执篡改、错误 ID 或哈希、无授权、配置或代码变化、目录复制和并发启动不能增加请求。已存在预留会阻断下一次发送。 |
| L–N | 密钥和失败正文不在输出或收据。只读核验不请求网络、不更新文件。回环与内存成功只报告离线验证。 |

Node.js 24.14.0 全量 `npm test` **582 项通过，0 失败**，原 562 项仍执行。新增定向在 Node.js 24.14.0 和实际 Node.js 18.0.0 均通过，各 20 项，由 7 项协议和 13 项运行器测试组成。Node 18 未跑全量。新增脚本通过 `node --check`，工作区和暂存区差异检查通过。本轮未改变 UI，因此沿用前一轮 Chromium 结果，未重跑页面测试。

准备阶段的真实搜索、网页、市场研究 POST 和模型请求均为 **0**。定向测试的请求限制在内存替身或 127.0.0.1 回环，未启动正式业务服务。正式计划由 Node.js 24.14.0 以 `prepare` 生成，并由实际 Node.js 18.0.0 在配置路径不可读的情况下使用计划摘要执行 `verify-only`。两个产物的 SHA-256 在只读核验前后完全一致。

## M3.3-R3 搜索质量方案

1. **查询本地化**。`planMarketQueries` 在后半组指定越南语或阿拉伯语语言参数，当前检索意图仍使用英文，产品词主要沿用输入。建议用小型确定性词表覆盖已审的产品族和统计、行业、渠道三种意图。保留三条当前英文查询，替换另三条本地查询。例如越南语产品词 `chậu rửa chén inox`、意图 `thống kê nhập khẩu`，阿拉伯语产品词 `أحواض مطبخ من الفولاذ المقاوم للصدأ`、意图 `إحصاءات الاستيراد`。未知产品沿用当前原词并记本地化缺口。每市场仍为 6 条，不发起翻译模型。离线用已知和未知产品对照检查本地语文本、意图、市场过滤和预算。
2. **页面候选排序**。`collectMarketEvidence` 当前按搜索结果首次出现顺序采集前 12 个 URL。建议在既有不超过 30 条命中的集合上先按规范 URL 合并，再以目标产品和国家的标题／摘要匹配、可核查发布主体线索、意图覆盖和来源主机多样性做有界排序。使用稳定的原始位置作并列排序键，先选不同主机，再用剩余候选补足。候选相关分和域名线索只决定抓取优先级，独立来源仍按抓取后的归属规则核查。保留所有原始命中和选取理由。用一个靠后官方来源、多条重复转载、错误国家、未知归属和同分候选固定样本验证；搜索 6 次、每条最多 5 个命中、最多 12 次页面传输及原有 SSRF／重定向规则均保持。

上一轮双 410 的具体上游原因仍未知。当前配置的验证覆盖一次有界 Responses 最小请求。Chat Completions 的参数兼容性和完整市场报告生成仍待验证。两轮正式运行授权均已使用，交付停在 M3.3-R2，等待独立审查。
