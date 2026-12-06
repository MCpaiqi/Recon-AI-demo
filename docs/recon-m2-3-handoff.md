# Recon-AI M2.3 受控小批量企业研究交接

## 基线与范围

2026-12-03 重新执行 `git fetch origin`。实际 `origin/main` 为 `2bdab8c57a59948b8838a3d7416ce2c26ad946ec`，与规划基线相同。祖先检查确认包含 M2.2 最终修复 `87f36c65e7dcf052ca996603c5681523339efdd6`，两者文件差异为空。开工隔离工作树位于 `C:/Users/paiqi/.codex/worktrees/recon-m2-3/Recon AI`，任务分支为 `codex/recon-m2-3`。基线全量回归 395 项通过。

实现提交为 `e1dded3420b2a5b062d51a6cb6501f969b0a7f6c`。本交接的文档提交置于其后。[GitHub 任务分支差异](https://github.com/MCpaiqi/Recon-AI/compare/2bdab8c57a59948b8838a3d7416ce2c26ad946ec...codex/recon-m2-3)

| 文件 | 职责 |
| --- | --- |
| `src/company-research/batch-model.js`、`batch-service.js`、`json-batch-repository.js` | 核对来源、预检和固定分配，校验持久清单，串行领取、停止和恢复收据。 |
| `src/company-research/service.js`、`acquisition.js`、`dossier-model.js`、`json-dossier-repository.js` | 在既有 scope 锁内重新核对和复用档案，从本次预算记账，给新档案存储三项批次标识。 |
| `src/http/company-research-batch-routes.js`、`server.js` | 接入五条接口、请求体限制、共享研究限流和 HTTP 断线信号。 |
| `public/company-research-batch.js`、`company-research-batch-controller.js` | 校验快照，显示清单、容量和逐项收据，管理单页串行执行和只读恢复。 |
| `public/app.js`、`index.html`、`styles.css`、两个既有 controller | 接入独立面板、明确的跨 run 查看、表单放弃确认和精确档案 GET。继续使用现有指针合并及 404 回退。 |
| `test/company-research/`、`test/frontend/`、`test/runtime/` | 临时目录下的模型与存储、并发、控制器、本机 HTTP 和 Chromium 验收。 |
| `README.md`、`package.json`、本文 | 操作、配置、测试入口及验收证据。 |

## API 和记账

下表路径相对于 `/api/company-research-batches`。返回均带 `Cache-Control: no-store`。

| 方法和路径 | 请求与返回 |
| --- | --- |
| POST `/preview` | `{targets:[{runId,companyId,leadId}]}`，200 `{ok,preview}`。保留完整选择、容量、缺口、排除原因与 `quoteHash`。 |
| POST 根路径 | `{batchId,targets,quoteHash}`，首次 201 `{ok,batch}`，相同请求重放 200。重算时发现变化返回 409 `BATCH_PREVIEW_STALE` 及 `details.preview`。容量不足返回 409 `BATCH_BUDGET_INSUFFICIENT`。同 ID 不同请求返回 409 `BATCH_ID_CONFLICT`。 |
| POST `/:batchId/items/:itemId/run` | 200 `{ok,batch,item}`。只领取下一行，同一行仅一次机会。尚未领取时使用单企研究限流，429 带 `Retry-After`。已终结行直接返回原收据。 |
| GET `/:batchId` | 200 `{ok,batch}`。首次读取时恢复遗留收据，仍缺确证的消费保持未知。 |
| POST `/:batchId/stop` | 200 `{ok,batch}`。先写停止意图和跳过项，再向当前批次请求传递取消。 |

预检、创建、回读、停止和终结行重放均不发起任何采集。企业按服务端 run/company/origin 分组，保留各自的原始 Lead 次序。人工拒绝的选中线索记录在排除列表；同组仍有可用线索时保留该企业。领取后在单企 scope 锁内重读来源，若该行已无未拒绝的选中线索则跳过。

默认每批至多 5 家、15 次搜索、30 次页面请求、300000 毫秒主动采集。单企最大预留沿用有效的 3 次搜索、6 次页面请求、60000 毫秒和页面并发 3、同主机 1。配置可进一步下调，零值有效。清单创建时一次固定全部分配，未用额度留在原行。总用量按已记录的搜索尝试、逐跳网页请求和截至截止/取消的主动时长汇总。行回执的 `wallDurationMs` 含 scope 等待与研究收尾。仅从档案找回回执时，整行墙钟耗时保持未知。

批次文件独立存放于 `data/company-research/batches/<origin>/<batchId>.json`，可用 `COMPANY_RESEARCH_BATCH_DATA_DIR` 设置根目录。文件外层保存进程标识，内层为带单调 `revision` 的批次。目录、来源和批次 ID 的短事务在同进程共享。生成档案使用 `budgetUsage.batch = {batchId,itemId,allocationId}`，并携带本次采集用量。缓存复用直接引用原档案，批次用量为零，保留其原版本预算及时间。

## 本机 HTTP 固定样本

以下摘录来自 Node.js 24.14.0 下实际回环请求。run 为 `e4306ac9-81de-4475-996f-a9f26aef1ade`，来源为 `fixture`。批次 ID 为 `9e26d975-05fa-4c66-a205-b29a6a60e063`。

| 请求 | 实测响应摘录 |
| --- | --- |
| POST preview | 200，`required={companies:3, search:0, page:6, activeDurationMs:180000}`，可执行 3 家，最大容量 5。 |
| POST create | 201，`revision=1`，预留 0/6/180000，实际 0/0/0。同请求重放返回 200 原清单。 |
| POST 第 1 行 | 200，Viet Sink，`outcome=reused`，本次 0/0/0，原 v1 `f457f1d5-4070-4249-9dbe-1959cdbfb4e3` 为 `complete`，历史页面用量大于零。 |
| POST 第 2 行 | 200，Shared Source Importer，`outcome=generated`，本次 0/2/2，v1 `204cb5e5-d5e6-4c3f-bb03-a19dd9127f92` 为 `partial`，档案记录该行分配 `280c94ab-d582-4fc6-ba48-52e46b3f63e2`。 |
| POST stop | 200，`revision=6`、`status=stopped`，2 家有档案、1 家跳过，累计 0/2/2。 |
| GET 批次、GET 指定档案和重启再次 GET | 批次响应与独立目录中的收据、重启后读取一致。档案按具体 ID 返回该行版本。比较原 run、共享索引、原缓存档案文件，三者字节完全一致。 |

处理中真实断开连接会取消固定样本页面请求，并在服务端保留已取得的部分档案与停止记录。回执发布期间断线的反例修复前确实领取了第二行，修复后第二行只得到跳过收据，额度和 Provider 均未开始。活动进程被终止时，原已完成档案依旧可读，运行中一行的搜索、页面和时间均记为 `null`，后续行标记 `service_restarted` 跳过。单档案发布失败保留本次实际消费；批次回执发布失败则由精确的三项标识及 run/company/origin 回读已保存产物。测试在恢复前为同企业另外生成了 v2，恢复仍引用本批的 v1。重复执行终结行保持原结果。

## 验收矩阵

| 编号 | 对应证据 |
| --- | --- |
| A1 | 本机 HTTP 3 家、8 次搜索、18 页、180000 毫秒时最多 2 家，缺 1 次搜索。拒绝创建且 Provider trace 不增。模型正例 9 次通过。 |
| A2 | 服务测试覆盖同公司多 Lead、同名异企、跨 run、错误映射、人工拒绝及执行前审核变化。被排除或无效关联均不采集。 |
| A3 | 模型和本机 HTTP 实测零搜索、非零页面；另测全零和零页面的额度计算及执行。 |
| A4 | 控制器用选择和发现修订撤销预检；服务端审核、配置改变后拒绝旧摘要并返回最新预检。 |
| B1 | 本机 trace 对比失败搜索调用和两个 HTTP 跳转请求。服务测试跨两个 Provider 共用次数额度、同时活动企业仅一个。 |
| B2 | 本机缓存旧档案历史用量非零，本批复用实耗为零，文件字节、ID 和版本保持一致。 |
| B3 | 服务端模拟档案发布失败，行状态 failed、搜索和网页用量大于零，随后合法企业成功保存。 |
| B4 | 失败行隔离、本机 `partial` 及既有档案主体不符、来源隔离用例通过。档案完整性沿用 M2.1 结果。 |
| C1 | HTTP 重放与两个同目录 Repository 并发创建，重复同内容只有一份收据，异内容报冲突。 |
| C2 | 真实并发运行与重放用例，当前行被拒重复领取，后续行不得越序，终结行重放无新增采集、无限流计数。 |
| C3 | 开始前、运行中、两项间停止；运行取消传到底层，已保存部分档案保留；行回执发布时断线的回归用例。 |
| C4 | 控制器丢失创建/行/停止回包、GET 失败及手动继续。HTTP 429 保留该行和分配，重放不重新扣限流。 |
| C5 | 真正发布不可变档案后模拟行收据写失败，精确恢复早于独立新版本的本批产物，Provider trace 不增。 |
| C6 | 实际重启中断混合批次，完成行原样，未知值和未开始项按中断记账，不再采集。 |
| C7 | 两个目录相同的 Repository 对同一运行项读取、尝试重复和停止，未误报重启或重复执行。 |
| D1 | Chromium 从隐藏的已勾选线索正确预检，跨 run 恢复只读。控制器拒绝过时预检和迟到快照。 |
| D2 | 1560px 批次两项处理时保留另一企审核 DOM、值、焦点与光标，观察批次不写档案指针。 |
| D3 | 控制器覆盖 run、company、origin、ID、版本错配。Chromium 对同一精确 GET 和重试注入错误版本，均保留指针；正确版本方可采用。 |
| D4 | 发现控制器验证新搜索、新选择能作废旧导航；Chromium 跨 run GET 延迟期间输入新编辑后停在当前 run。 |
| D5 | 单企在途请求与批次同 scope 串行，批次检查缓存得原版本；独立单企 refresh 后批次仍引用旧版本。同页纳入批次的研究按钮禁用。 |
| D6 | 浏览器刷新和持 locator 页面只 GET。控制器覆盖存储损坏或写失败、较旧快照与同 revision 内容冲突。 |
| D7 | Chromium 验证保留草稿、明确放弃再导航及等待 GET 时的新编辑取消导航，无自动 PATCH。 |
| E1 | 本机 HTTP、原文件字节对比、磁盘复核和重启回读。 |
| E2 | 390/1440/1560px 真 Chromium。键盘启动和查看、长企业名和窄屏按钮、右栏与抽屉均实测，无横向溢出和页面脚本错误。 |
| E3 | 三份未改 M2.2 原复现 ZIP 的主要脚本分别 10/10、5/5、3/3。既有发现浏览器及档案浏览器场景完整执行。 |

## 命令、环境和原工作区

| 检查 | 实测结果 |
| --- | --- |
| `npm ci --offline --no-audit --no-fund` | 基线和从暂存树导出的干净源码快照均按锁文件安装，退出 0。 |
| 基线 `npm test` | Node.js 24.14.0、npm 11.9.0，395 通过，失败 0，退出 0。 |
| 最终 `npm test` | 同一运行时，421 通过，失败 0，退出 0。包含批次模型、服务、前端控制器及 7 项批次本机 HTTP。 |
| 实际 Node.js 18.0.0 | 定向执行 19 个入口，194 通过，失败 0，全部退出 0。范围包括批次、原单企服务、档案与发现控制器、发现投影及全部 runtime HTTP。Node.js 18 全量回归未执行，本轮按任务要求执行定向范围。 |
| `npm run test:discovery-browser` | Chromium 156.0.8078.4、Playwright Core 1.64.1，原 13 组，退出 0。 |
| `npm run test:company-dossier-browser` | 原 8 组，退出 0。包括同源跨页指针、未写新版和 `GET v3(404) → GET v1 → GET v2`。 |
| `npm run test:company-research-batch-browser` | 5 组，退出 0。三个视口完整批次、1440px 停止、1560px 跨运行导航。 |
| 三个 M2.2 原复现脚本 | 10/10、5/5、3/3，分别退出 0。原断言原样运行。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 22 个变更脚本和差异检查全部退出 0。 |

最终验证输出位于用户临时目录的 `recon-m23-verified-*.log`，截图位于 `C:/Users/paiqi/AppData/Local/Temp/recon-m23-browser-i3CdBg`。固定样本使用独立临时目录、索引、档案和批次文件。

原工作区分支仍为 `codex/recon-m0`，HEAD 为 `e086bc431dad85b33e8c61062229384d4289fdd6`，暂存区为空。原 `.gitignore` 保持未暂存。开工和收尾分别计算原 `.gitignore` 与 `docx/` 文件的 SHA-256，共 40 个文件，所有路径与哈希一致，包含 6 个原复现 ZIP。

本轮适用于单进程受控环境。额度属于本批。页面刷新和重启只读恢复；后台调度、自动续跑、强制批量刷新、跨批次阶段总预算、部署留待后续。真实 Provider 和三家真实企业的人工业务核查待授权。

## 三家真实企业核查模板

待授权和执行，样本公司尚未选择。实际调用量记录搜索、页面请求、主动时间，联系记录需列逐值来源、记录 ID 与原观察时间。人工核查公开联系归属不包含发送邮件、拨号或触达。

| 序号 | run / company / dossier ID 和版本 | 企业主体与依据 | 目标国家关系与依据 | 目标商品关系与依据 | 联系值、来源、原观察时间 | 资料缺口 | 实际调用量 | 人工结论 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 待选 | 待核查 | 待核查 | 待核查 | 待核查 | 待核查 | 待执行 | 待验收 |
| 2 | 待选 | 待核查 | 待核查 | 待核查 | 待核查 | 待核查 | 待执行 | 待验收 |
| 3 | 待选 | 待核查 | 待核查 | 待核查 | 待核查 | 待核查 | 待执行 | 待验收 |

M2.3 完成固定样本交付后停在任务分支等待审查。
