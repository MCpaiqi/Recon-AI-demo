# Recon-AI M3.3-R3.2 第二轮真实双市场验收

2026-12-05（香港时间）。本轮确认三份报告落盘，零额度工程回读通过。越南两版为 `unavailable`，沙特为 `partial`。沙特保留了两条范围有限的正文事实，核实的合格独立来源仍为 0；远程业务模型没有成功，双市场演示资格为 `not_qualified`。

| 维度 | 本轮状态 |
| --- | --- |
| `engineeringVerification` | `verified`，正式 API、存档、零额度缓存、重启和 Chromium 检查通过 |
| `remoteModelVerification` | `failed`，沙特的两个 HTTP 200 候选均被业务校验拒绝 |
| `sourceAudit` | `reviewed_with_gaps`，只审阅已保存片段，外部网页补查 0 |
| `demoQualification` | `not_qualified`，越南缺有效正文，双市场均缺两个合格独立组，模型业务未成功 |
| `humanConfirmation` | `pending`，等待用户确认 |

## A 授权与执行基线

已重新 fetch，任务分支 `codex/recon-m3-3` 的本地、跟踪引用与实际远端均为 `c22a80d637ea45d197d217890c85ecff3d757989`，开工工作树与暂存区干净。相对实现提交 `5f82cdeb195c8fd4d990bcd0e6ba77166beacbf9` 仅新增 R3.1 验收文档。独立比较 Git 树指纹一致，正式运行沿用 Node.js 24.14.0、原 dotenv 优先级、gpt-6.1-sol、xhigh 与 HTTPS。当前端点指纹与已通过的 R2 最小模型预检匹配，TLS 证书校验开启，测试注入及配置阻塞均为 0。

| 绑定 | 实际核验值 |
| --- | --- |
| 运行 ID | `60a579f4-1ba1-46da-9a8c-0750be418ce3` |
| 计划 SHA-256 | `3daa9a691fe2f0177a79790baa3e0f7eee8bd68bb7c73d75baae13d939d414d9` |
| 规范输出 | `%LOCALAPPDATA%\Recon-AI\market-acceptance\m3-3-r3-2-2026-12-05` |
| 配方 | `market-report-v11` |
| 模型端点指纹 | `e0db3af1f84d14264598941e25d4b73bd65971de645c97a4df6b2dbf4c1d5cc5` |
| 输入 | 不锈钢厨房水槽，当前公开资料 |
| 预留前 | 三个场景 `not_run`，`reservedAt=null`，没有执行记录 |

原目录用 `--prepare` 复核一致，计划和收据字节均未变化。正式执行前独立校验计划 SHA-256，于香港时间 17:17:12.663 将用户授权、运行 ID、代码、预算和三场景范围持久化到同一 `acceptance-receipt.json` 的 `authorization`。再次验证原计划摘要及授权记录后，于 17:17:21.828 启动唯一一次 `--live --browser`。计划文件未改动。

## B–D 场景执行与版本链

| 场景 | 回执 / 报告 | 用量 搜索／抓页／模型 | 主动时间 | 报告级别 |
| --- | --- | --- | --- | --- |
| VN 首次 | `confirmed` · `b04a9077-19d2-41eb-9e91-7a2406fa4777` · v1 | 6／12／0 | 18,644 ms | `unavailable` |
| SA 首次 | `confirmed` · `af661d4e-c3cf-403c-96cb-fe5a4de73f53` · v1 | 6／12／2 | 61,953 ms | `partial` |
| VN 刷新 | `confirmed` · `2af769eb-b7bb-415c-b7c4-df022223725b` · v2 | 6／12／0 | 2,946 ms | `unavailable` |

按 VN 首次、SA 首次、VN 刷新顺序执行，三次 HTTP 200 均与落盘对象一致。VN v2 以前表 VN v1 为前驱，两版输入哈希相同；SA 为独立的 v1。用量合计 **18／36／2**，主动时间 **83,543 ms**，符合单场景 6／12／2／180,000 ms 和整轮 18／36／6／540,000 ms 的限制，抓页限制为总并发 3、同主机 1。没有触发工具停采，完成三个预留即收尾。无额外研究、模型预检或重跑；费用未知。

## 真实搜索

18 次搜索均返回 HTTP 200，成功 6／6／6，失败 0／0／0。Provider 的返回量取查询执行记录，进入证据链的命中每条查询最多 5 条，故两种数量分列。

### VN 首次与刷新各执行以下六条

| 序号 | 语言 | 意图 | 实际查询文本 | Provider 返回量 |
| --- | --- | --- | --- | --- |
| 1 | `en` | `statistics` | stainless steel kitchen sink Vietnam imports public statistics | 9／9 |
| 2 | `en` | `industry` | stainless steel kitchen sink Vietnam industry report | 8／8 |
| 3 | `en` | `channels` | stainless steel kitchen sink Vietnam wholesale distribution | 9／9 |
| 4 | `vi` | `statistics` | chậu rửa chén inox Việt Nam thống kê nhập khẩu | 8／8 |
| 5 | `vi` | `industry` | chậu rửa chén inox Việt Nam báo cáo ngành hiệp hội | 8／8 |
| 6 | `vi` | `channels` | chậu rửa chén inox Việt Nam kênh phân phối bán buôn | 8／8 |

### SA 首次执行以下六条

| 序号 | 语言 | 意图 | 实际查询文本 | Provider 返回量 |
| --- | --- | --- | --- | --- |
| 1 | `en` | `statistics` | stainless steel kitchen sink Saudi Arabia imports public statistics | 9 |
| 2 | `en` | `industry` | stainless steel kitchen sink Saudi Arabia industry report | 8 |
| 3 | `en` | `channels` | stainless steel kitchen sink Saudi Arabia wholesale distribution | 8 |
| 4 | `ar` | `statistics` | حوض مطبخ من الفولاذ المقاوم للصدأ المملكة العربية السعودية إحصاءات الواردات | 9 |
| 5 | `ar` | `industry` | حوض مطبخ من الفولاذ المقاوم للصدأ المملكة العربية السعودية تقرير القطاع جمعية تجارية | 9 |
| 6 | `ar` | `channels` | حوض مطبخ من الفولاذ المقاوم للصدأ المملكة العربية السعودية قنوات التوزيع تجارة الجملة | 9 |

| 场景 | Provider 返回／保留命中 | 命中按查询语种 | 规范 URL 候选 | Top-12 主机 | 高相关候选 题摘与存档复核 | 潜在原始来源 排序信号 |
| --- | --- | --- | --- | --- | --- | --- |
| VN 首次 | 50／30 | en 15 · vi 15 | 30 | 10 | 4 | 0 |
| SA 首次 | 52／30 | en 15 · ar 15 | 23 | 12 | 3 | 1 |
| VN 刷新 | 50／30 | en 15 · vi 15 | 30 | 10 | 4 | 0 |

每场景的 15 条英语查询命中均含可辨认的英文主题词。两次 VN 的各 15 条本地查询命中均含越南语特征字母，SA 的 15 条本地查询命中均含阿拉伯字母。这是标题／摘要统计，正文语种和市场适用性单独核查。高相关候选仅表示存档题摘或片段明确指向产品及市场议题；未能取得正文者的实际供销和统计范围为未验证。排序原始来源信号只命中 SA `doc_8`，所存题摘实际谈食品减损，核查后为不相关。未入选及全部命中的排名、完整原因、URL 对应和逐页传输留在仓库外 `search-quality-audit.json` 与原始报告。

## Top-12 候选和页面质量

排名信号码 P 为产品、M 为市场、D 为域名、I 为检索意图、H 为主机多样性、T 为意图多样性、O 为潜在原始来源。分数是候选排序信号。高相关标签不计为商业证据。

### VN 两次的 Top-12 排名、分数和页面结局一致

| 排名 | 候选 | 分与信号 | 抓页结果 | 存档复核 |
| --- | --- | --- | --- | --- |
| 1 | `doc_19` · m.made-in-china.com | 24 · P M I H T | `page_budget_exhausted` | 多地区商家商品题摘；首跳 302，终跳无名额，目标市场供销待核。 |
| 2 | `doc_20` · www.exportgenius.in | 22 · P M I H | 403 | 高相关候选。题摘明确越南不锈钢水槽进口商；HTTP 403，商业名单和统计口径待核。 |
| 3 | `doc_7` · metric.vn | 15 · P D H | 200 | 越南语电商报告关键词相关；存档正文只有文档声明，统计方法和范围未知。 |
| 4 | `doc_9` · nobinoxvietnam.com.vn | 15 · P D H | 200 | 越南语不锈钢材质选择说明。正文支持产品描述，销售地域和供销范围未知。 |
| 5 | `doc_1` · www.exportgenius.in | 16 · P M | 403 | 高相关候选。题摘聚焦越南与不锈钢厨房水槽进口；HTTP 403，原始数据及时间口径待核。 |
| 6 | `doc_22` · nobinoxvietnam.com.vn | 13 · M D I T | 200 | 越南语进口厨具营销文章。保存片段不足以定位到所选材质在当地的明确供销句。 |
| 7 | `doc_17` · www.yellowpages.com.vn | 11 · M D I | 200 | 高相关候选。题摘为越南不锈钢水槽供应商目录；正文仅保留目录页头部，供应者及条件需核实。 |
| 8 | `doc_29` · carysil.vn | 11 · M D I | 200 | 高相关候选。越南语搜索摘要是当地经销商产品范围线索，混有花岗岩与不锈钢。正文保留菜单和地址，缺少实际供销声明。 |
| 9 | `doc_6` · www.facebook.com | 10 · P | 200 | 社交媒体帖子题摘出现 inox 304，存档无正文，区域适用性未核实。 |
| 10 | `doc_13` · www.verifiedmarketreports.com | 10 · P | 200 | 全球报告标题被保存为四条目录候选；审阅判为全球研究页栏目，不是越南商品或市场证据。 |
| 11 | `doc_30` · kimquoctien.com | 10 · P | 200 | 产品列表题摘支持产品线索，正文仅有菜单和商品分类，未核实供销地或售价口径。 |
| 12 | `doc_12` · www.sbdi.co.kr | 9 · M I | 200 · `unsupported_content_type` | 越南厨房用具报告范围较宽；PDF 内容类型不支持，目标材质和方法未核实。 |

### SA 的 Top-12

| 排名 | 候选 | 分与信号 | 抓页结果 | 存档复核 |
| --- | --- | --- | --- | --- |
| 1 | `doc_1` · jawdah.sa | 21 · P M D H | 200 | 高相关候选。Jawdah 页面保存面向沙特项目的不锈钢厨房水槽供应原文。厂商范围内采用。转载提示和原始归属尚未确认。 |
| 2 | `doc_14` · www.facebook.com | 15 · P I T | 200 | 社交平台题摘指向 Jeddah 采购讨论，正文未取得，地域与商品材质不能仅依帖子标题核验。 |
| 3 | `doc_7` · ar.sinkcustom.com | 10 · P | 200 | 阿拉伯语目标商品标题保存为目录线索。没有沙特供应或覆盖声明。 |
| 4 | `doc_12` · hinox.sa.com | 10 · P | 200 | Hinox 产品标题仅支持商品规格。菜单片段不能确认制造地或市场覆盖。 |
| 5 | `doc_13` · www.ekuep.com | 10 · P | 200 · `page_body_too_large` | 高相关候选。English 题摘指向沙特商用不锈钢厨房水槽；HTTP 200 后正文超限，不作事实。 |
| 6 | `doc_16` · www.aquacubic.com | 10 · P | 403 | 阿语不锈钢厨房水槽选购文章、无明确沙特供应，HTTP 403。 |
| 7 | `doc_21` · www.noon.com | 10 · P | 403 | 阿语题摘销售水槽配件，产品类别错配；HTTP 403。 |
| 8 | `doc_22` · al-sultanco.com | 10 · P | 200 | 本地语商品题摘存在型号与 URL 路径不同的线索，正文只保留购物模板；不采纳型号、单价或市场推论。 |
| 9 | `doc_3` · matrixsinks.com | 9 · M I | 200 | 高相关候选。Matrix 网站文章引用 Hinox 的沙特产品制造定位，存档可核对第二手表述，缺原始出处及独立性证明。 |
| 10 | `doc_8` · flwp.gfsa.gov.sa | 7 · D O | `ECONNRESET` | 官方域名触发潜在原始来源信号，但阿语题摘为食品损失和浪费，与目标产品不相关；连接复位。 |
| 11 | `doc_2` · www.indexbox.io | 6 · M | 200 | 沙特综合水槽付费报告落地页。题摘的比例估计无完整范围、方法或可读原始表，未作为统计事实。 |
| 12 | `doc_15` · radiant-sa.com | 6 · M | 403 | 不锈钢洗手盆或用途不明商品，不能等同于不锈钢厨房水槽，HTTP 403。 |

| 场景 | 实际传输状态 | 成功保存片段页 | 剔除仅文档声明 | 有明确产品和市场正文 | 有正文但无事实 | 目录候选页／条目 | 截取 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| VN 首次 | 200×9、302×1、403×2 | 8 | 6 | 0 | 8 | 1／4 全球栏目，均未核为商品 | 6 |
| SA 首次 | 200×8、403×3、连接复位×1 | 7 | 6 | 2 | 5 | 2／2 商品目录线索 | 6 |
| VN 刷新 | 200×9、302×1、403×2 | 8 | 6 | 0 | 8 | 1／4 全球栏目，均未核为商品 | 6 |

VN 两次各有一份 HTTP 200 的 PDF 因内容类型不支持而失败，首位多地区目录首跳 302 已记用量，终跳触及页面预算而跳过。SA 的 Ekuep HTTP 200 响应正文超限，官方食品减损页面连接复位，另有三次 403。三个场景均未记录抓页超时。成功保存片段的页数含菜单、壳页和不完整正文；这些计数不等于可用商业证据。

## G 已保存证据与来源审核

逐条核对了 SA 摘要、分析和三条事实的 ID 及原文引用。VN 两版无事实或分析可核查。未取得可用于本轮的数值事实，统计期、单位、币种和完整范围均未建立。地址、产品属性、目录、店铺价格和付费报告题摘不构成全国需求、市场占有率或进口规模证据。

| 资料与引文定位 | 核查结论 | 合格独立来源 |
| --- | --- | --- |
| SA `doc_1`，`ev_15d0d4a9-ef59-4e34-b683-5dedd9ac83c0`；同厂搜索摘要 `ev_0d00eacb-ba3b-4283-a3a4-e81232fa1575`。 [Jawdah](https://jawdah.sa/en/products/sanitary-ware-drainage/sinks/) | 原文明确提到不锈钢厨房水槽供应沙特相关项目。结合保存的相邻厂商标识可定位主体；引文以 `Ltd.` 开头，页面另有表格转载提示，缺原始归属链接。厂商自述只支持其产品及项目覆盖，摘要不另计。 | 0 |
| SA `doc_3`，`ev_6045e37f-d9db-4c1a-8013-77952d7d3a34`。 [Matrix Sinks](https://matrixsinks.com/top-kitchen-sink-suppliers-in-saudi-arabia/) | 原文为 Hinox 将自身定位为沙特不锈钢厨房水槽等设备制造方的二手转述。Hinox 目录只补充产品线索，缺原始声明连接，不能证明本地成交、全国覆盖或独立性。 | 0 |
| VN 最新 `doc_29`，`ev_b4f41d99-ffac-4129-a403-6e2d1cc9fbbf`。 [Carysil](https://carysil.vn/blogs/goc-bao-chi/nha-nhap-khau-va-phan-phoi-chinh-hang-chau-rua-chen-da-granite-va-inox-tu-carysil) | 题摘原词 `nhà nhập khẩu và phân phối chính hãng chậu rửa chén đá granite và inox`。正文只保存模板与联络上下文，不能核实越南供销声明。 | 0 |
| SA `doc_7`，`ev_61709bd2-4f4f-486a-8152-53e6359a8e63`。 [阿拉伯语商品页](https://ar.sinkcustom.com/products/stainless-steel-kitchen-sink/) | 目录原文 `حوض مطبخ من الفولاذ المقاوم للصدأ`，只定位商品，市场适用性为 `unknown`。 | 0 |

两条沙特正文引用在现有保存片段中未见可否定该句的本地语言限定，完整页面上下文仍待查证。没有可用于演示资格的已核实独立来源组。若另获来源审核授权，优先复查上表的 Carysil 正文、Jawdah 原文与转载说明、Matrix 对 Hinox 的原始引用链。此处 URL 来自本轮存档，外部页面补查 0 次；站外链接和商品详情未访问。

## 模型业务判定

| 场景 | 模型协议／HTTP | 耗时 | 实际状态 |
| --- | --- | --- | --- |
| VN 首次与刷新 | 未尝试 | — | 无合格观察可供合成，`not_used` |
| SA 第 1 次 | Responses／200 | 30,291 ms | `model_candidate_rejected` |
| SA 第 2 次 | Chat Completions／200 | 16,092 ms | `model_candidate_rejected`，最终 `local_fallback` |

沙特候选输出未通过现有合成校验。存档只支持到拒绝类型，具体拒绝条件未知。沙特发布内容使用有可定位引文的本地回退，业务模型成功次数为 0。既有 R2 最小探测结果仍有效，当前市场报告生成链路尚未验证。

## E–F 零额度回读及 Chromium

正式采集子进程退出后，用同目录和零额度服务回读。三份报告在首次回读和重启后共完成 6 次精确 GET。两次缓存核验 POST 分别返回 VN v2、SA v1，均为 `fromCache=true`，搜索、页面、模型和主动时间用量为 0，报告文件无新增。原采集快照中的报告文件 SHA-256 逐个一致。

Chromium 156.0.8078.4 在 1440px 与 390px 共 6 组通过，合计 16 次市场报告精确 GET。检查了证据事实和引文、实际用量，以及 VN 历史版与当前版往返。浏览器非 GET 写入 0、页面脚本异常 0；12 个外站请求意图被路由阻断，未发出。6 张截图留在正式目录。收尾确认端口关闭且运行锁已释放。

## v9 与 v11 真实对照

| 场景与配方 | 结果 | 保存片段页／有效市场正文页 | 目录条目 | supported／inferred／conflicting | 合格独立组 | 模型业务成功 | 搜索／抓页／模型 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| VN 首次 v9 | `unavailable` | 8／0 | 0 | 0／0／0 | 0 | 0 | 6／12／0 |
| VN 首次 v11 | `unavailable` | 8／0 | 4 | 0／0／0 | 0 | 0 | 6／12／0 |
| SA 首次 v9 | `partial` | 7／0 | 0 | 0／1／0 | 0 | 0 | 6／12／2 |
| SA 首次 v11 | `partial` | 7／2 | 2 | 2／1／0 | 0 | 0 | 6／12／2 |
| VN 刷新 v9 | `unavailable` | 8／0 | 0 | 0／0／0 | 0 | 0 | 6／12／0 |
| VN 刷新 v11 | `unavailable` | 8／0 | 4 | 0／0／0 | 0 | 0 | 6／12／0 |

两轮用量均为 18／36／2。报告等级和合格独立组没有变化。v11 将沙特从单条搜索线索扩展为同一厂商线索加两条有限正文观察，并保存了阿拉伯语目录线索。越南仍缺可验证市场供销正文，全球研究栏目不得作为目录商业证据。两轮搜索命中可能随时间与查询变化，模型 Provider 也已更换。真实结果的差异不能单独归因于排序。R3.1 的固定样本 Precision@12 对照独立记录；本轮真实精度没有据此推定。

## H 历史保护与交接

开工及收尾均核对第一轮市场验收的 24 个文件（共 42 条路径记录）、两轮模型预检 12 个文件和原工作区 64 个受保护路径。原报告、证据、旧双 410 回执与 API 配置文件指纹一致。原工作区 `codex/recon-m3-1` 干净。

| 仓库外实测文件 | SHA-256 |
| --- | --- |
| VN 首次原始报告 | `c5ede9b8ece56ed41daa569a4f6802dbcbd3e012dac0e6f18a4c6c6dc7c1d285` |
| SA 首次原始报告 | `8198cd5a7b8703353609a581a7bbaeae565f0fc5ec1afd7f6c91c02871acc3a4` |
| VN 刷新原始报告 | `0745547daf1b795d06da4db7384890384bcd2e08b31b34652376ce44bea37257` |
| `source-audit.json` | `850761a5f0c2bd3621d823cb8184a67039344eec07ecc7a2a10a633bd5a11cca` |
| `search-quality-audit.json` | `547eabc17a5a11f67b216dbe3fcb9f0bcce72a278804de5c4d703931b632e746` |
| `acceptance-receipt.json` | `644575154320cf0ba4eb44a66135ac0ef8414598bf590087ae2721ead19c86b0` |

本次仅交付验收文档，采用 R3.1 已验证的 600 项全量及双版本定向回归记录，本轮未重跑 `npm test`。实际浏览器和历史读回按本轮回执单独核验。所有日志、截图、原始报告、收据和审阅明细均保存在仓库外。

双市场候选门槛尚未达到。VN 无适用的市场观察，两国均缺至少两个可核查的独立正文来源组。当前稳定证据限于少数产品和供销描述；完整统计口径、真实模型业务合成和补充来源核查尚未完成。`humanConfirmation` 为 `pending`。交付停在 M3.3-R3.2，等待独立审查。
