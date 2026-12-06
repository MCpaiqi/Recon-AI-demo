# Recon-AI M3.4.2-LIVE-R1 DNS 预检记录

2026-12-06（香港时间）。状态 **BLOCKED_DNS**。Windows 系统 DNS 和 Node.js 两轮均仅返回 198.18.39.235（IPv4），生产地址校验两次拒绝。旧执行仍处于停采状态。本轮未调用 prepare，未创建或认领新计划。

## Git 与执行基线

| 项目 | 核验结果 |
| --- | --- |
| 仓库及分支 | MCpaiqi/Recon-AI，codex/recon-m3-4-2 |
| 开工 HEAD | 42300f68e52956c5a1423af36ee0bb48b4ce8d54。重新 fetch 后与实际 GitHub 分支一致，工作树和暂存区干净 |
| 原绑定实现 | b0a51be688f40c617b3b3f46e82c0891b670f725。开工 HEAD 相对该实现仅新增 M3.4.2 及 M3.4.2-LIVE 两份验收文档 |
| main 及历史分支 | main 和 codex/recon-m3-3 均为 67e6bd24dff69be79395942de10ee036b98ec64b，codex/recon-m3-4-1 为 4c04058fe8daaf67daee2b9ffff5d5b9cfa9ad7c |
| 执行环境 | Node.js v24.14.0。沿用显式本地配置文件中的独立 UN_COMTRADE_API_KEY，只核验存在性及格式，状态为 configured_untested |

## DNS 实测

Windows 使用系统默认解析配置上的 Resolve-DnsName，分别以 DNS-only 查询 A 与 AAAA。Node.js 使用 dns.lookup(host, { all: true, verbatim: true })。生产检查每轮使用 resolvePublicAddress(officialHost, lookup, false)，直接以同一系统 lookup 重解析并检查全部结果。两轮间隔约一秒。以下时间为香港时间。

| 轮次 | Windows A 与 AAAA | Node.js 实返地址 | 生产校验 |
| --- | --- | --- | --- |
| 1 | 00:53:47.233–00:53:49.072。A 为 198.18.39.235（IPv4），AAAA 未返回地址 | 00:53:49.257 开始。198.18.39.235（IPv4） | 00:53:49.307–00:53:49.309，拒绝 |
| 2 | 00:53:50.355–00:53:50.359。A 为 198.18.39.235（IPv4），AAAA 未返回地址 | 00:53:50.478 开始。198.18.39.235（IPv4） | 00:53:50.488–00:53:50.490，拒绝 |

全部实返 IP 地址均未通过已有公网地址规则。198.18.0.0/15 在 IANA 登记为基准测试用途，全球不可达。两轮结果一致，现有结果不足以定位 Clash Verge／Mihomo 或其他具体网络组件。系统代理、DNS、TUN、hosts、TLS 和 Adapter 均未更改。本轮只验证 DNS 条件，远程 HTTPS 可达性及 API Key 权限仍未知。 [IANA IPv4 特殊用途地址表](https://www.iana.org/assignments/iana-ipv4-special-registry)

本机 DNS 明细保存于 %LOCALAPPDATA%/Recon-AI/trade-live-r1-verification-2026-12-06/dns-preflight.json，SHA-256 为 79c3251c1c9e662ebe9ed07c5e64c4fb5448699c82ebe2ab16c694b99767d051。

## 旧执行完整性与新计划状态

旧目录为 %LOCALAPPDATA%/Recon-AI/trade-acceptance/m3-4-2-registered-2026-12-06，运行 ID 为 065e9a95-2d9f-4b73-8903-1e6338592d11。原计划 SHA-256 为 da2e20050fe25993e162f386ef7111c9f0bdfbf8d9b2e3b6cd09c2e0280b1972，原初始回执 SHA-256 为 d7665eb64ec6c5ff2a25bea09fefd28d821b8afabce04c8721ce1db134456436。目录中 9 个文件的路径和 SHA-256 比对一致。旧计划、授权、认领、消耗的第 1 项预留和停采回执均保持原样。旧 verify-only 在开工和收尾均返回 executionStarted=true、requestCount=1、unconfirmed=0，正式停采补充回执仍为 stopped / security_blocked。 [旧正式运行验收](recon-m3-4-2-live-acceptance.md)

| 新计划项目 | R1 实际状态 |
| --- | --- |
| 新运行 ID、计划 SHA-256、绑定提交、初始回执 SHA-256 | 未生成 |
| 新输出目录 | 建议路径 %LOCALAPPDATA%/Recon-AI/trade-acceptance/m3-4-2-registered-r1-2026-12-06 未创建 |
| 新计划 verify-only | 无新计划，未执行 |
| 新计划授权、预留、贸易 HTTP GET | 0、0、0 |

将来通过 DNS 后的计划仍覆盖 2024 年越南、沙特数据集可用性，以及两国 HS 732410 的 World 和中国伙伴切片。预算仍为最多 6 次 GET、单次 15 秒及 2 MiB、整体 110 秒、前次完成后至少间隔 2 秒。重试、重定向和匿名回退均为 0。下一次**应在认领和预留之前**重复同样的 DNS 检查。任何实返地址不符合规则则在认领前停止。正式发送时由现有 transport 再执行生产 DNS 检查。

## 回归与保护

- 实际 Node.js v24.14.0 执行 market-statistics 定向套件，37 项通过，0 失败、0 跳过，覆盖传输上限、取消、重定向、限流停采、计划绑定与预留。仅新增本验收文档，未重复全量 685 项、Node.js 18 和 Chromium。
- M3.4.1 匿名预览 17 个文件、两轮市场验收 24／19 个文件、两轮模型预检 12 个文件、R4.2 239 个文件／280 个路径、R4.3 18 个文件与原工作区 64 个受保护文件均通过历史及当前哈希检查。当前 API 配置与本轮开工一致。旧正式运行目录完整性另按上述 9 文件检查。
- 本轮真实贸易 HTTP GET、真实搜索、网页采集、模型调用、市场研究 POST 均为 0。市场报告配方维持 market-report-v14。注册档数据待验证，历史匿名预览仍为 blocked_no_usable_data，演示资格 not_qualified，人工确认 pending。

停在 **BLOCKED_DNS**，等待运行环境通过既有 DNS 规则。
