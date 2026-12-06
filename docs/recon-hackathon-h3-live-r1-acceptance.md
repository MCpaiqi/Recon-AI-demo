# Recon-AI H3-LIVE-R1 最小真实客户案例补验

正式执行停在 `STOPPED / PAGE_ACCESS_DENIED`。候选阶段完成两次实际网页传输，确认合格企业 **0 家**。沙特经营关系和渠道角色仍缺乏足够证据，企业研究和模型阶段未启动。

## 计划与历史

[原准备记录](recon-hackathon-h3-live-r1-prepared.md) 保留了当时的 `BLOCKED_DNS`。用户调整 Fake-IP 排除后，在认领前分别用 Windows 和 Node.js 进行了两轮复核。Safana、Tafassell、IKEA 的解析地址均通过生产公网地址检查。DNS 复核只确认解析条件，各站点的 HTTP 结果见下表。

| 项目 | 核验值 |
| --- | --- |
| 运行 ID | `093d409a-efc1-4f05-81bc-30eb4f622d25` |
| 实现绑定 | `8a52b989cc812da0df5453b7a7c4b1dd71bebfc9` |
| `plan.json` SHA-256 | `fefff6b777fb47c562fb7aa205ca11889c737d073bed728feaab287ca7fdb19b` |
| `initial-receipt.json` SHA-256 | `ad80c419f769e84ee61774b1c2516f8d0cdc9b7252f0d7ea7ad91bc784339bfe` |
| 执行器 SHA-256 | `b514b6c66c8507548aaf309415dfb51643055f256da14d8ddc777028d043aa53` |

正式目录位于 `%LOCALAPPDATA%/Recon-AI/business-acceptance/hackathon-h3-live-r1-sa-2026-12-06`。计划、初始回执、授权、独占认领、预留、实际传输记录及已取得的候选证据随执行结果留存，本次封版只读核验了正式目录的 18 个文件。HTTP 403 记录保留状态与停采原因，响应正文未归档。

## 实际执行

| 顺序 | 目标 | 结果与证据 |
| --- | --- | --- |
| 1 | `safanaonline.com` | HTTP 200。已取得企业标识和目标商品匹配证据，记录了一个页面公开邮箱，状态为 `observed`，可达性未核实。沙特经营关系及经销、进口或批发角色仍待核实。 |
| 2 | `tafassell.com` | HTTP 403。执行器按封存规则记录 `PAGE_ACCESS_DENIED` 并停止。 |
| 3 | `www.ikea.com` | 未访问，未预留。 |

| 阶段 | 封存上限 | 实际结果 |
| --- | ---: | --- |
| 新搜索 | 0 | 0，候选来自历史命中 |
| 候选网页核查 | 6 次传输 | 2 次持久化预留、2 次传输、2 次 HTTP 响应，未确认请求 0 |
| 单企业研究 | 4 次传输 | 0，合格企业 0 家，无档案 |
| 模型 | 本次执行授权为 0 | 0，无档案可进入事实许可检查点 |
| 重试、贸易 API、市场研究 POST、SMTP 与邮件发送 | 0 | 0 |

执行前的离线演练 **12 项通过**，覆盖历史归档重放、预留计量、档案门槛、采集顺序和企业研究接入。事后校验在零 Provider 请求下核验 **11 条执行事件**，结果为 `verified`。只读结果在 `%LOCALAPPDATA%/Recon-AI/hackathon-h3-live-r1-execution/post-verification.json`，其中原 H3-LIVE 的 37 个正式文件保持不变。

`liveLeadVerification=partial_unverified`。 `liveDossierVerification=not_run`。 `liveOutreachVerification=not_run`。 `demoQualification=not_qualified`。 `humanConfirmation=pending`。真实候选与联系证据仅供内部核查。 [最终封版记录](recon-hackathon-rc.md)
