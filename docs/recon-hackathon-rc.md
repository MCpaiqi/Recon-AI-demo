# Recon-AI Hackathon-RC 封版记录

2026-12-06，冻结黑客松产品原型。固定样本工作流已经通过技术演示验证。是否参赛、公开展示或录像，由项目负责人依据比赛规则最终确认。真实获客、真实企业档案与真实 AI 客户开发仍待验证。

## 工程基线与功能

开工重新 fetch 后，本地及 GitHub 的 `codex/recon-hackathon-h3` 均为 `c8537abf3abaaabb5dbedef9efc03194d054cf88`，工作树和暂存区干净。远端 `main` 为 `67e6bd24dff69be79395942de10ee036b98ec64b`。相对 H3 实现提交 `5f93cbaa361a57908cb4d1330263bb1bc6a2b0c2` 的差异仅涉及文档。RC 更新 README 和封版文档，保留原有依赖、测试入口、UI、`market-report-v14` 及历史报告契约。 [H3 工程验收与全量测试](recon-hackathon-h3-acceptance.md)

- 市场报告展示商业来源、逐值引文与历史版本，并通过明确的产品和国家上下文进入潜客发现。
- 贸易统计面板展示年度金额、原产伙伴占比、年度缺口和排名可用性。HS 732410 涵盖不锈钢水槽及洗面盆，商品范围宽于厨房水槽。
- 潜客列表展示样本企业的匹配依据和待确认事项，并支持进入企业研究档案。匹配评分用于研究排序。
- 客户开发展示策略与英文草稿，支持编辑和分别复制主题、正文或完整邮件。固定样本的实际生成模式显示为「固定样本演示」。外联流程止于用户可复制的草稿。

## 演示启动与验证

需要 Node.js 18 或更新版本，RC 实测使用 **24.14.0**。提前运行 `npm ci --no-audit --no-fund`。现场执行 `npm run start:demo`，打开终端打印的 `Fixture demo` 地址，或从总览点击「进入示例工作流」。依赖预装后可断网演示。刷新会回读当前进程保存的报告和档案。服务中断时重新启动并打开新打印的链接，重启会创建新的案例目录和报告 ID。 [README 快速启动](../README.md#黑客松-demo-快速启动) · [三分钟演示指南](recon-hackathon-demo-guide.md)

| 核验 | RC 实测 |
| --- | --- |
| 实际启动 | `npm run start:demo` 成功，服务实际监听 `127.0.0.1` |
| Chromium 156.0.8078.4 | 1440px 和 390px 完整链路通过。两种宽度均显示固定样本、6 家虚构企业，完成企业研究、策略草稿、英文邮件编辑及三种复制操作，页面无横向溢出 |
| 示例档案与历史导航 | 两份不同企业的完整示例档案实际打开。历史市场报告、刷新后恢复工作流、返回对应历史报告及上下文错配拒绝均通过 |
| 合成贸易统计 | 界面显示「公开演示 · 合成数据」。2022、2024 标为合成样本，2023 标为年度缺口，伙伴构成、份额及排名未取得；界面未显示内部历史快照、HTTP 400 或内部来源详情 |
| 内部隔离 | 注入无效测试凭据及测试档案路径后，公开端仍走 fixture，未使用注入的档案。即使附上测试令牌，内部统计入口也返回 503 |
| 网络计量 | 浏览器外部请求 0，服务端 Provider 请求尝试 0。真实搜索、网页传输、模型、贸易 API 与邮件发送全部为 0 |
| 全量回归 | 沿用 H3 在 Node.js 24.14.0 的 769 项全量结果，零失败、零跳过。RC 文档变更未重跑全量 |

本机冒烟日志为 `%LOCALAPPDATA%/Recon-AI/hackathon-rc-verification/browser-smoke.log`，同目录下 `screenshots/` 仅包含公开固定样本画面。历史保护前后清单 SHA-256 一致，为 `d8ed178081bed346715713e7a1c7c623eec58023c977e132ed27b515728d783e`，包含 **1,609 个文件、1,953 个路径**，覆盖历史验收目录与原 H3-LIVE-R1 的 18 个正式文件。另核对了原工作区 **64 个受保护路径**、本地 Git 排除规则与当前 API 配置，均保持不变。

## 真实覆盖与公开范围

沙特内部研究已有 2022 年和 2024 年 R2 历史快照的 World、中国原产伙伴金额和占比。2023 年尚无统计行，2024 年全部伙伴请求曾返回 HTTP 400，全国伙伴排名仍不可计算。真实金额、占比、可反推原值的图表、原始响应、企业联系信息及内部验收截图不进入公开材料。公开演示使用隔离的合成统计、虚构企业及固定样本邮件。 [统计取数验收](recon-m3-4-3-live-acceptance.md) · [H3-LIVE-R1 停采记录](recon-hackathon-h3-live-r1-acceptance.md)

| 维度 | 状态 |
| --- | --- |
| engineeringVerification | `verified` |
| fixtureDemoVerification | `verified` |
| liveLeadVerification | `partial_unverified` |
| liveDossierVerification | `not_run` |
| liveOutreachVerification | `not_run` |
| publicDisplayVerification | `fixture_only` |
| demoQualification | `not_qualified` |
| humanConfirmation | `pending` |

停在 `HACKATHON_RC`。真实数据覆盖与公开许可的后续工作列入 [赛后 backlog](recon-hackathon-post-contest-backlog.md)。
