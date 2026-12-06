# Recon-AI H3-LIVE-R1 真实客户案例补验准备

## 结论

补验计划已封存，实际执行状态为 `BLOCKED_DNS`。历史搜索命中足够形成 3 个网页待核候选，计划内新增搜索额度为 0。当前确认合格的沙特企业仍为 0。本轮未发送搜索、商业网页、模型、国家／企业贸易 API、市场调研 POST、SMTP 或邮件请求。

开工 fetch 后，H3 本地和实际 GitHub 远端均为 `8a52b989cc812da0df5453b7a7c4b1dd71bebfc9`，暂存区和工作树干净。远端 `main` 为 `67e6bd24dff69be79395942de10ee036b98ec64b`。执行源码物理字节核验和 Git blob 指纹与 H3-LIVE 一致，指纹为 `8bd0b6d66ae5d1b8f71a444a8ddab5692aefb58b55f552dd427d3ba7084be4ff`。当前报告仍为 `market-report-v14`，保存的沙特报告按 `market-report-v11` 读取。

## 历史命中与误判复现

通过正式 `JsonLeadRepository`、原授权和认领、27 条传输日志及独立回读，确认原运行 `f41f6e50-2e92-4466-ba57-f15cfadc7b2a`、原计划 `f32ff609ef5acf7f61c8fa5a9069b8286a5af7f56a07fed7ab2642b759f90113` 和原发现 `aee01318-3088-470f-88b6-86747c52ab13` 一致。原 6 次预留及传输启动、5 个 HTTP 响应和第 6 次未取得 HTTP 响应的停采状态完整保留。旧计划的授权和额度已封存。

- 从 `searchObservations`、`evidenceRecords`、`queryPlan` 和 `queryExecutions` 恢复 **40/40 条仓库保存的结构化命中**。五个成功查询分别为 8、8、7、8、9 条。每条均有保存的 URL、标题、摘要、原查询 ID 和文本、证据 ID 与采集时间。其中 8 条摘要显示错误或不可用。原正式目录的 37 个文件里没有原始 SerpAPI 响应体，无法重建完整供应商响应、原始排名或摘要之外的网页正文。
- 40 条命中涉及 35 个精确原 URL、33 个仅移除搜索跟踪参数后的页面、29 个域名。逐条区分候选企业渠道、厂商参考、目录、统计库、行业文章、非沙特页面、平台和重复记录。详细分类及来源留在仓库外 `candidate-review.json`，SHA-256 为 `c5d409c2eb64a4f998c79a56a375d7cf8091136139f96b786d554b921877b829`。
- 用实际历史摘要重放生产发现引擎，复现加拿大进口商商品目录被当作一条 `exploratory` 候选。该集合页的总标题由 `company-name.js` 的搜索回退赋予 0.3 置信度，标题或摘要中的 `importers` 被角色启发式识别，HS 字面匹配达到探索门槛。归并后正式身份、沙特范围和商品范围均为 `unknown`，`eligibleForVerified=false`。具名目录档案的正向对照能够保留具体公司并区分目录发布者，同时保留地域未知。本轮只在私有补验清单排除集合页，未修改生产解析或资格规则。

## 候选网页和 DNS

以下 URL 来自历史搜索。计划请求目标去掉 `srsltid` 搜索跟踪参数，原 URL 与证据映射在本机封存。公司主体、沙特经营、渠道角色和联系方式都尚待核查。目录展示和厂商身份均不能证明采购意向。

| 名次 | 初始 HTTPS 页面 | 筛选依据 |
| --- | --- | --- |
| 1 | [safanaonline.com 厨房目录](https://safanaonline.com/collections/kitchen) | 摘要出现明确不锈钢厨房水槽型号及沙特线索，供应主体和渠道待核 |
| 2 | [tafassell.com 商品页](https://tafassell.com/en/stainless-steel-kitchen-sink-sink-waterfall-silver-/p941183489) | 摘要出现厨房水槽商品及本地商业站点线索，沙特经营与业务角色待核 |
| 3 | [www.ikea.com 沙特水槽目录](https://www.ikea.com/sa/en/cat/kitchen-sinks-24263/) | 明确的沙特目录路径，需核实不锈钢款式及当地运营主体和商务渠道 |

Windows `Resolve-DnsName -DnsOnly` 查询 A／AAAA，Node.js 24.14.0 使用系统 `dns.lookup({all:true,verbatim:true})`。同一批 Node 结果原样进入生产 `resolvePublicAddress(host, lookup, false)`。两侧返回相同 IPv4，均无 IPv6 记录。

| 主机 | Windows A / Node IPv4 | 生产公网地址规则 |
| --- | --- | --- |
| safanaonline.com | 198.18.44.174 | Fake-IP，拦截 |
| tafassell.com | 198.18.44.175 | Fake-IP，拦截 |
| www.ikea.com | 198.18.44.176 | Fake-IP，拦截 |
| serpapi.com | 198.18.44.160 | 同样触发网页规则。此主机不在本次请求计划内 |

候选网页的生产抓取会检查全部解析地址并固定通过检查的连接地址，`allowTunFakeIp=false`。上一轮固定 SerpAPI 入口使用系统 DNS 与严格 TLS，未用网页抓取器的公网地址筛查。环境未设置 HTTP、HTTPS、ALL 代理或 Node 环境代理开关，TLS 仍开启。只读预检没有发出 HTTP，无法确认 HTTPS 可达性，也无法把上一轮第六次失败归因于 Fake-IP。

候选网页解封需要用户在本机配置中处理 `safanaonline.com`、`tafassell.com`、`www.ikea.com` 的 Fake-IP，再保存新的 DNS 预检记录。执行前所有候选实际解析地址须通过生产公网地址规则，独立授权也必须到位。封存的 DNS 快照和回执保持原字节。

## 新计划

| 绑定项 | 值 |
| --- | --- |
| 新运行 ID | `093d409a-efc1-4f05-81bc-30eb4f622d25` |
| 计划 SHA-256 | `fefff6b777fb47c562fb7aa205ca11889c737d073bed728feaab287ca7fdb19b` |
| 初始回执 SHA-256 | `ad80c419f769e84ee61774b1c2516f8d0cdc9b7252f0d7ea7ad91bc784339bfe` |
| 实际实现 SHA | `8a52b989cc812da0df5453b7a7c4b1dd71bebfc9` |
| 独立目录 | `%LOCALAPPDATA%/Recon-AI/business-acceptance/hackathon-h3-live-r1-sa-2026-12-06` |
| 封存／执行 | `PREPARED` / `BLOCKED_DNS`，授权 0、认领 0、预留 0、真实请求 0 |

额度为候选网页最多 6 次实际传输、单家企业研究最多 4 次实际网页传输、单独条件 Responses 最多 1 次、搜索 0。页面串行，单次最多 15 秒、1 MiB，同 HTTPS 源内单跳重定向逐次计量。三个阶段主动时间上限分别为 90、60、15 秒。模型最多 1200 输出 token。认证、访问控制、限流、运输异常、超时、取消、安全或持久化失败触发停采。各阶段上限独立，禁止重试、转用额度和模型协议回退。

外置 `r1-replay.mjs` 保留历史原查询、证据 ID、URL、采集时间和本次页面核查时间，复用 `HttpPageFetcher`、企业提取及资格审核。重放和人工筛选始终标记为历史线索复用，新增搜索为零。未来若有合格公司，将明确建立新的派生发现／企业身份，通过 `LeadRepository` 与生产 `researchCompany` 读取和保存独立档案。准备工具只有 `prepare` 与 `verify-only`，正式执行器仍须把独立授权、原计划哈希、新认领和逐次持久预留接入，且先离线复核。模型须在存档后由用户批准该档案指纹及具体事实。

## 验证及边界

Node.js 24.14.0 的企业识别、资格与补充查询定向验证 **21 项通过**。实际归档回放和受限网页入口 **3 项通过**，覆盖历史证据关联、篡改拒绝、同源重定向计量、跨域阻断、Fake-IP 拦截与无认领拒绝。计划 `verify-only` 核验实现与归档哈希、新物理目录、完整预算、配置与零请求回执。全量 769 项结果沿用 H3，本轮未修改生产源码，未重跑全量。

`npm run start:demo` 的同一 Demo 入口在 Chromium 156.0.8078.4 的 1440px 和 390px 完成报告、潜客、档案和邮件编辑复制的固定样本流程，两档均无浏览器外部请求。新版计划、历史搜索摘要和截图留在仓库外，Demo 视觉和公开合成数据保持原样。

历史市场与模型验收、贸易数据与派生档案、H1/H2/H3、原 H3-LIVE 37 个正式文件、64 个受保护路径、Git 本地排除及当前 API 配置前后哈希一致。真实案例仍待验证，`demoQualification=not_qualified`，`humanConfirmation=pending`。停在 `BLOCKED_DNS`，未合并 `main`，未发布正式 Release。
