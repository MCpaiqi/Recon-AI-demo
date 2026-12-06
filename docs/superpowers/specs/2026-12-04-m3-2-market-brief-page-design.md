# Recon-AI M3.2 市场简报页面接入设计与验收范围

日期：2026-12-04。状态：待实施。本文件固定产品行为和验收边界；[实施计划](../plans/2026-12-04-m3-2-market-brief-page.md)规定文件、步骤和交付。

## 1. 目标与基线

用户在现有「市场调研」页提交产品、目标国家和可选关注窗口，查看 M3.1 已保存的简报及逐值来源，主动重新采集，并按精确报告 ID 查看上一版或恢复本次报告。

- 已核对 `main`：`b07cba7678873aa7c0b4d9dc17d59af8003e5044`，包含 M3.1 的 PR #7。当前配方为 `market-report-v9`，`schemaVersion` 仍为 `1`。
- 沿用已有 `codex/recon-m3-2`。原计划提交为 `f4322189b3fa86692724c8e76e0ecfefc43c57dc`；`docx/` 忽略规则已单独提交为 `10dbd60ce8150bed813e09f3e7c8cec8223a6dfe`。开工重新核对远端，不从旧 main/M0 重建或覆盖这条分支。
- 依据：[M3.1 交接](../../recon-m3-1-handoff.md)、[市场路由](../../../src/http/market-research-routes.js)、[服务](../../../src/market-research/service.js)、[报告模型](../../../src/market-research/report-model.js)、[存储](../../../src/market-research/json-report-repository.js)。历史验收不代表本次实现已通过。

## 2. 全局约束

- 使用原生 HTML/CSS/JavaScript ESM 和现有 Node.js >=18 基线，不引入前端框架或新运行依赖。
- 只接入已有市场报告合同；不修改 M3.1 的事实抽取、数字口径、来源归组、配方、缓存系列或历史报告文件。
- 新市场页面只调用 `POST /api/market-research` 与 `GET /api/market-research/:reportId`；保留旧 `/api/research` 及服务端使用的 `public/research-report.js` 兼容行为。
- 后端 `resultStatus`、事实状态、来源归属、数字和原始时间保持原值；未知值保持未知，不在浏览器生成机会分、价格带、市场规模或商业结论。
- 固定样本和回环 HTTP 是本次验收范围；真实 Provider、人工业务核查、合并 main、部署及后续里程碑不在本次实施范围。
- 本地验证通过后按根目录 `AGENTS.md` 自动提交并推送同名任务分支，核对实际远端引用；不强推或改写共享历史。

## 3. 页面与输入

保留 `#view-research`、现有导航与响应式视觉。表单采用 `product`、`country`、可选 `horizon`；主按钮为「生成市场简报」。报告提供「重新采集此报告」「查看上一版」「返回本次报告」和只读失败时的「重新读取」。

| 输入 | 接口约束 | 页面行为 |
| --- | --- | --- |
| product | 去首尾空白后必填，最多 200 字符 | 不自行合并产品规格或别名 |
| country | 去首尾空白后必填，最多 80 字符 | 自由输入；用越南/VN、沙特阿拉伯/SA 作提示，由服务端识别 |
| horizon | 若发送则非空、最多 80 字符；省略默认「当前公开资料」 | 空白时省略；与来源统计期分开，不承诺未来预测 |
| refresh | 布尔值，默认 false | 只有明确「重新采集此报告」才发送 true |

示例只填表；导航、输入变化及展开证据不发 POST。未知国家保留原输入，按服务端 `MARKET_UNSUPPORTED` 与 `unavailable` 呈现，不当作表单 400。

首屏展示产品、国家、关注窗口、版本、生成时间、状态与摘要。其次是事实及逐值引用、分析、缺口与待验证动作、来源和用量。长来源及执行明细可用原生 `details` 展开。标题与归属始终来自正在显示的报告，不取尚未提交的草稿。

## 4. 接口与失败

| 操作 | 请求与响应 | 采用规则 |
| --- | --- | --- |
| 普通提交 | POST `{product,country,horizon?}`；返回 `{ok:true,report,fromCache,requestUsage}` | 采用返回报告。缓存命中保留原 ID、时间及历史生成用量 |
| 重新采集 | 同一 POST，取本次报告的 `input.product`、`input.country.raw`、`input.horizon`，加 `refresh:true` | 采用新版本，包括有效 unavailable；不暗中混入上一版事实 |
| 恢复/上一版/返回 | GET 精确 ID；返回 `{ok:true,report}` | 只读，ID 必须对应目标；没有列表 API 或按 ID 刷新 API |

`complete` 表示后端判定本次来源与采集覆盖达到要求，不表示市场需求或商业价值已获人工验证。`partial` 保留内容及缺口；`unavailable` 显示不足原因。新接口没有 `empty` 状态。

HTTP 200 且合法的 unavailable 是有效新快照，新 ID 成为本次报告，同系列旧版仍可按前驱读取。网络、非成功 HTTP、JSON/身份/必需结构异常是操作失败：保留已显示报告及指针，单独提示，不造新报告、不自动重新采集。400/413 提示输入问题；429 使用 `Retry-After`；GET 失败提示读取问题。没有可靠采集收据时用量未确认，不能声称零消耗。

旧配方报告可按原 ID 只读恢复。重新采集采用其输入，但后端按当前配方建立或继续系列，允许 recipeVersion、inputHash 和版本编号变化。上一版只沿新报告自身 previousReportId，不保证刚查看的旧配方报告在这条链中；不拒绝合法的新系列 POST，也不拼接跨系列前驱。

## 5. 状态、版本与恢复

| 状态 | 含义 |
| --- | --- |
| draft | 当前表单；开始请求时复制快照，之后编辑不修改在途请求或已显示报告 |
| currentReport | 最近采用的主动 POST 或有效恢复报告，是「本次报告」锚点；不承诺全局最新 |
| viewedReport | 正文当前查看的版本；历史 GET 只改变它，不替换本次锚点 |
| attempt | 类型、方法、输入快照/目标 ID、意图序号、状态、错误和本次 POST 收据 |

1. 同一当前在途输入的重复提交只发一次 POST；用户明确提交不同合法输入时可取代旧请求。刷新和版本按钮在请求处理中防重复，控制器入口也防重；不增加取消队列或自动重试。
2. 最新用户请求拥有呈现权。旧成功、错误、404 和 finally 均不得改变新请求的报告、指针、用量、忙碌状态。忽略旧响应不等于后端采集已取消，不作这种承诺。
3. 编辑草稿时原报告继续可见，提示仍展示已保存报告。恢复/历史 GET 不回填草稿、不抢焦点。刷新取 currentReport.input，不取草稿；历史视图先返回本次报告，再允许刷新。
4. 上一版取 viewedReport.previousReportId，可连续回退；校验精确 ID、同 inputHash/来源模式/配方及前驱版本关系。返回本次报告精确 GET currentReport.id；不猜 ID，不拼接不同系列版本链。
5. `sessionStorage` 独立键 `recon-ai:last-market-report:v1` 只存 `{schemaVersion:1,reportId}`，不存正文或用量。历史回读不改指针，重载恢复本次锚点。本轮不做跨标签同步或多查询历史列表。
6. 首次进入市场视图，有合法指针且无更新主动操作时 GET 一次；重复进出不重复恢复。主动查询优先于在途恢复。存储读写失败或坏指针不阻断手动查询；写失败时内存导航仍可用，提示刷新恢复可能不可用。
7. 有效恢复 404 仅在请求仍拥有呈现权且存储仍指向同 ID 时清该指针。迟到 404 不动新指针；临时 GET 失败保留指针；历史 404 保留当前正文。只读重试保留失败操作及精确 ID，只发 GET。
8. 报告缺少 ID、必要输入/集合、有效 schema/状态，或与目标 ID/系列不符时不采用。旧配方缺少可选字段时显示未知。浏览器不重跑后端解析或重算 inputHash。

## 6. 内容与用量合同

### 6.1 事实和来源

- summary 为 `{text,factIds,evidenceIds}`。事实、分析、证据、待验证动作分别呈现；analysis.factIds 与 nextSteps.evidenceIds 可定位。
- supported/inferred/conflicting 按原状态解释；supported 不写成「人工已核验」。冲突读数全部保留，不平均或择一。归属声明、假设、否定及其他证据原文不自动升级为事实。
- 按本报告 evidenceId 解析全部 citations.quote，包括额外样本/预测限定引文。同 URL 的不同证据记录不合并丢失。只核对结构及引用对应，不在前端重判语义。
- 悬空引用显示「来源不可定位」及原字段诊断，该行不呈现正常「有来源支持」标签。报告原 resultStatus 不在前端重算。可选发布元数据缺失时显示未知。
- sourceDocuments 展示发布机构、原始来源声明、已确认的原始 URL、是否转载及采集状态；不明归属保持未知。独立正文数用 coverage.independentBodySources，组别用 coverage.independentSourceGroups，不数域名或来源卡片代替。
- reasons/uncertainties 只有 code 也可见：已知码映射中文，未知码保留原码。缺口保留可用 queryId/documentId；not_selected 不显示成抓取失败。

### 6.2 数字和时间

- numeric 保留 `measure,rawValue,scale,unit,currency,geography,productOrHs,period,valueKind,coverage,basis`；fact.value 与量级共同解释，不能把 2.4 百万 USD 显示成 2.4 USD。0 与 null 分开，未知单位/币种/量级不补造。
- 已观察与预测、总体与样本、目标国家与更大区域分别标记；不换汇、不加总冲突数字、不把样本放大为市场总量。
- input.horizon、numeric.period、generatedAt、retrievedAt 及可用 publishedAt/eventAt 分别标识。缺发布时间不拿抓取时间顶替。
- 纯定性事实仍可形成可读报告；缺数字不创建机会分或空壳市场规模卡。

### 6.3 用量

| 数据 | 含义与边界 |
| --- | --- |
| POST requestUsage | 本次 search/page/modelRequests/activeDurationMs，绑定请求及报告 ID；缓存命中实际零值原样展示 |
| viewedReport.budgetUsage | 正在看的报告生成时的历史用量、限制、时间；不当作 GET 或本次刷新耗用；cost:null 为未知 |
| GET | 无 requestUsage/fromCache；标「读取已保存报告，本次未采集」，不编造接口收据或挪用上次 POST 用量 |
| HTTP/网络异常 | 无可靠收据，用量未确认，不自动 POST 重试 |

evidenceOrigin 标明 fixture/live；modelMode 独立说明未使用、本地、远程模型或本地回退，不等同完整性。执行明细读取后端 query/page/model 记录，不在浏览器重新计量。

## 7. 渲染与其他模块保护

外部文字、原文、错误均安全渲染；链接只允许无凭据的绝对 HTTP(S)，危险 URL 仅作文本。保留原始来源文字，外链用 `rel="noopener noreferrer"`，不新增浏览器直连 Provider 或远端代理。

使用独立、简短的 role=status 与 aria-busy，不让整个长报告成为 live region。保留键盘操作；表单、正文、状态局部更新。1440px/390px 可读长引文、URL 及完整口径。

市场异步回调不切换导航、不重绘发现/企业详情、不触发审核 PATCH。原审核草稿、DOM、选区与焦点不能被晚到结果清空。CSS 限定市场区，保留现有抽屉及宽屏详情。

## 8. 固定验收矩阵与结束条件

八组按风险分层覆盖，不做所有错误、视口和版本的全排列。违反本合同的缺陷继续修复；无关抽取语法、来源识别和新产品能力单独记录。

| 编号 | 固定行为与对照 | 证据 |
| --- | --- | --- |
| A | docx/ 规则已提交；原 M0 唯一旧忽略差异经核对后清理；文档/ZIP 字节不变，其他改动保留 | Git diff、check-ignore、远端引用、本地哈希 |
| B | VN/SA 精确归属，空窗口省略，示例/导航零 POST，未知国家原文保留，正式页面对旧 /api/research 调用为零 | 控制器、实际 HTTP/Chromium |
| C | 三种状态；两个独立来源但有缺口仍 partial；code-only 原因；定性/冲突/预测/样本/0/null；全部引用和安全链接 | 投影边界测试、浏览器代表显示 |
| D | 初次 POST、缓存零新采集、显式刷新；200 unavailable 正式采用，网络/HTTP 失败保留旧版；用量跟随版本 | 控制器、实际 HTTP/磁盘/请求轨迹 |
| E | 三代链两次 previous 再 return；精确 GET，历史不覆盖 current；只读重试；旧配方原 ID/对象回读，重新采集可采用当前配方新系列 | 控制器、API/浏览器代表路径 |
| F | 同输入一次 POST，不同输入新请求胜出；旧成功/失败/finally/恢复 404 不覆盖；草稿和报告身份分开 | 延迟替身、Chromium 请求控制 |
| G | 重载及同源重启后只 GET 恢复；进入视图幂等；当前 404 只清对应指针，暂时失败保留；存储拒绝仍可本页操作 | 控制器、实际 Chromium/回环服务 |
| H | 市场 1440/390 键盘、长文、状态/错误；1560 晚到结果不损坏发现审核 DOM/草稿/焦点；三套现有浏览器及完整 Node 回归 | 实际运行与 Git 检查 |

八组具备实际结果，完整 npm test、约定 Chromium 通过，Node 18 兼容有实测，交接及提交已推送核实后，停在 M3.2 等待审查。不以固定测试总数代替行为验收。

C1 禁用端口计量 P3 保持独立登记。若完整回归遇已有计时不稳定，核对基线，记录未改代码的定向结果及受控重跑；不删测试、放宽断言或把反复重试当无条件通过。真正阻断如实报告。
