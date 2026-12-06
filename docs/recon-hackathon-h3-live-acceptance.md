# Recon-AI Hackathon-H3-LIVE 真实业务验收

## 状态

正式执行停采于 `STOPPED / search_transport_failed`。发现结果保留为 `partial`。5 次搜索返回 HTTP 200，第 6 次传输启动后未取得 HTTP 响应。归档保留 2 条探索性候选，核查后无可确认的沙特客户。页面、企业档案和模型阶段均未启动。本机固定样本演示仍为黑客松候选，真实业务链路未通过独立验收。

| 维度 | 结果 |
| --- | --- |
| `engineeringVerification` | `verified`，执行器离线演练、真实停采及事后证据回读通过 |
| `fixtureDemoVerification` | `verified`，实际 Chromium 1440px、390px，完整回环流程 |
| `liveLeadVerification` | `partial_unverified`，发现保存成功，2 条搜索线索，0 条核实合格 |
| `liveDossierVerification` | `not_run`，发现阶段停采 |
| `liveOutreachVerification` | `not_run`，无已核验档案或事实许可 |
| `publicDisplayVerification` | `fixture_only`，真实企业、邮件和受限统计未获公开许可 |
| `demoQualification` | `not_qualified` |
| `humanConfirmation` | `pending` |

## 授权及实现绑定

开工重新 fetch。H3 本地及 GitHub 任务分支均为 `d7ebd33b6b2514c246ae6e61e83656d137967615`，`main` 为 `67e6bd24dff69be79395942de10ee036b98ec64b`。工作树、暂存区干净，绑定实现到审查 HEAD 仅新增 H3 验收文档。实际核对 293 个受管文件的 Git blob、精确工作树字节及索引隐藏标志，255 个执行范围文件指纹为 `8bd0b6d66ae5d1b8f71a444a8ddab5692aefb58b55f552dd427d3ba7084be4ff`。本机 `dotenv` 17.4.2 的 14 个安装文件与锁文件所指缓存包逐字节一致。

| 绑定项 | 实际值 |
| --- | --- |
| 运行 ID | `f41f6e50-2e92-4466-ba57-f15cfadc7b2a` |
| 实现 | `5f93cbaa361a57908cb4d1330263bb1bc6a2b0c2` |
| 计划 SHA-256 | `f32ff609ef5acf7f61c8fa5a9069b8286a5af7f56a07fed7ab2642b759f90113` |
| 初始回执 SHA-256 | `7d8e794b3ed4351faf405139478751f1c8ed14aba4da04443258b4b425a88c3c` |
| 旧市场报告 | `af661d4e-c3cf-403c-96cb-fe5a4de73f53`，`market-report-v11` |
| 报告字节 SHA-256 | `8198cd5a7b8703353609a581a7bbaeae565f0fc5ec1afd7f6c91c02871acc3a4` |
| 执行器文件组 SHA-256 | `b9d28a8b5f45e567d35f42e18e6e77052bbac88e92ce8079d682ac1d9888f6f5` |
| 工具离线演练回执 SHA-256 | `0176205c151d676f1ddbbab849776788f51913b407f0e895ed9aeb2226187eed` |

沿用封存时的 `DOTENV_CONFIG_PATH` 和 Node.js 24.14.0。认领前的原 `verify-only` 核对计划、初始回执、物理目录、配置指纹、报告副本、零认领及零用量。搜索和模型配置均存在，模型端点指纹仍匹配。只读系统 DNS 检查固定搜索主机时收到 TUN Fake-IP。固定 SerpAPI HTTPS 请求沿用系统 DNS 与 TLS 校验。商业网页抓取仍固定 `allowTunFakeIp=false`，本次未进入该阶段。连接错误的上游原因未确认。

真实范围为一次发现及最多两家企业研究。发现限 8 次搜索、18 次页面传输、180 秒。每家档案限 2 次搜索、6 次页面传输、60 秒。封存总上限 12 次搜索、30 次页面传输、315 秒主动时间及 1 次附条件的 Responses。条件模型额度在授权文件内为零，模型事实许可为空。原 `plan.json` 与 `initial-receipt.json` 全程保持原哈希。执行认领通过不可覆盖的文件持久化一次。

## 执行器与用量

外置执行器使用生产 `LeadDiscoveryEngine`、`LocalLeadDiscoveryAiProvider`、`SerpApiSearchProvider`、`HttpPageFetcher`、`researchCompany` 及三个既有 Repository。发现使用全新隔离索引，禁用国家和企业贸易 Provider 及远程 HS Provider。生产源码保持绑定。策略阶段如有合格档案，当前执行器只生成本地草稿和许可清单，真实模型须另行确认其具体事实。

Node.js 24.14.0 离线检查共 **29 项通过**，包括账本 3、生产传输边界 9、生产业务入口重放 1、模型契约 11、源码完整性 5。搜索回调以空值放行，页面回调严格返回 `true`。已验证独占认领、阶段及总额度、失败不返还、落盘失败不发、预留和发送意图落盘期间超时不发、搜索禁止跟随重定向、网页逐跳预留、鉴权／限流／传输异常停采、并发请求遵守共享取消、模型仅允许单次 Responses 且无审批时零请求。正式执行没有注入替身。

| 阶段 | 实际结果 | 预留 | 传输启动 | HTTP 响应 |
| --- | --- | ---: | ---: | ---: |
| 单次 SA 发现 | 保存部分结果，用时 16.033 秒 | 6 搜索 | 6 搜索 | 5，均为 HTTP 200 |
| 发现网页 | 停采时仍未发送 | 0 | 0 | 0 |
| 企业档案一 | `not_run` | 0 | 0 | 0 |
| 企业档案二 | `not_run` | 0 | 0 | 0 |
| Responses | `not_run`，事实许可未启动 | 0 | 0 | 0 |

已启动的第 6 次搜索约 7.917 秒后由生产 Provider 记录为 `SERPAPI_CONNECTION_ERROR`，没有 HTTP 状态。该预留已消耗，上游是否收到请求不明。执行级取消阻止余下搜索及页面任务。真实贸易 API、企业贸易数据 API、市场研究 POST、模型、SMTP 与邮件发送均为 0。没有重试、延期发送、额度转用或额外网页核查。

## 证据与内部案例

发现运行 `aee01318-3088-470f-88b6-86747c52ab13` 从 5 个搜索响应记录 40 条原始命中，留下 2 条探索性候选。一个候选只涉及同一网页的厂商产品及制造摘要，官网归属、沙特实际经营、进口／经销／批发角色、联系方式及采购需求未核实。另一项是加拿大政府进口商商品分类查询的标题，既不代表一家企业，也不符合目标地域。原记录保持，内部复核将其排除。没有可核实的公开联系值、合格企业档案、可报批模型事实、真实策略或英文邮件草稿。没有发送邮件。

正式目录为 `%LOCALAPPDATA%/Recon-AI/business-acceptance/hackathon-h3-sa-2026-12-06`。企业名称、摘要和链接位于本机 `internal-case-summary.md` 与 `discovery-review-input.json`。执行器、演练及只读核查位于 `%LOCALAPPDATA%/Recon-AI/hackathon-h3-live-verification`。真实案例材料未纳入公开 Demo 或 Git。

## 事后检查和演示范围

独立只读核查重放 **27 条日志事件**，比对原计划和初始回执、授权与认领、绑定实现和执行器、每次预留与底层传输、响应和停采，复读正式报告与发现对象并重建上下文。未完成的发送意图为 0，另有 1 次已启动但未取得响应的传输。授权、认领、执行结果和发现档对应的 SHA-256 保留在本机审计资料。历史档案、64 个受保护路径、Git 本地排除和 API 配置哈希一致。当前市场配方仍为 v14，历史 v11 按原契约读取。

实际 Chromium 156.0.8078.4 在 1440px 和 390px 执行固定样本工作流，浏览器与 Demo 服务均为零外联。公开页 2022／2024 显示合成样本，2023 显示年度缺口，伙伴构成、份额及排名未取得。内部 R2 历史快照和 HTTP 400 已从公开演示口播中剥离。验收记录和 [演示指南](./recon-hackathon-demo-guide.md) 为本轮仅有的仓库差异，H3 PREPARED 的 769 项全量结果沿用，本轮未重跑。

停在本次真实执行结果，待独立审查。后续任何新发现都需新的明确授权。本轮没有合并 `main`、创建发布标签或发布正式 Release。
