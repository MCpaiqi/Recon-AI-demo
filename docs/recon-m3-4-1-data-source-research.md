# Recon-AI M3.4.1 专业贸易数据源研究

核查日期为 2026-12-05（香港时间）。优先选择 UN Comtrade 作为 M3.4.2 的首个统计 Provider。公开文档支持所需的年度商品及伙伴维度，本轮匿名预览尚未取得目标记录。推荐基于官方接口和免费注册档设计，覆盖率须在另行授权后核实。国别官方表为复核与手动补充渠道，WITS 作为比较和查证入口。真实结果见[验收记录](recon-m3-4-1-acceptance.md)，项目接入见[统计契约](recon-m3-4-1-statistics-contract.md)。

## 数据源能力矩阵

| 数据集和发布者 | 官方覆盖与粒度 | 访问、认证和额度 | 许可与尚未证实的能力 |
| --- | --- | --- | --- |
| **UN Comtrade**，联合国统计司汇集各国指定报告机构数据 | 公共数据平台约 200 个国家和地区，历史可追溯至 1962 年，但频率、分类、详细字段和时间覆盖按报告国、期及数据集核实。货物支持年与月、HS 商品和报告国／伙伴、进口／出口及再进口、再出口。可查 World 与伙伴分项，关税线产品在某些报告国可超过 HS6。两目标国的 2024／732410 记录本轮未取得。 | 官方 API。匿名与免费注册、Premium 各档见下表。报告国供数由联合国校验、归一并发布，覆盖日期和修订应查发布说明。 | 内部使用、对外衍生分析与原始数据分发分别处理。当前本机保留两份小响应，长期保存、外部展示和导出另外核查。 [官方来源说明](https://uncomtrade.org/docs/what-are-the-data-sources-for-un-comtrade/) [数据功能](https://uncomtrade.org/docs/content-of-data/) [覆盖与修订](https://uncomtrade.org/docs/data-availability/) [UN Shop](https://shop.un.org/databases#Comtrade) |
| **沙特 GASTAT**，International Trade in Goods Statistics | 国家商品进、出、再出口，年度、季度、月度各有方法说明。非油主要由 ZATCA 提供，油品由能源部门提供。年度方法说明使用 HS 2022，金额用 SAR，进口 CIF、出口 FOB；进口伙伴为原产地、出口伙伴为目的地。净重基础字段为 kg，部分展示按吨，部分商品另有件数。行政数据可修订。官方目录列有按 HS × 国家拆分的进口金额年、月表。 | 公开方法、报告、数据库目录及嵌入 Tableau 的详情入口。核实到目录及详情页，未查询数据视图。旧官方报告有 Excel 附表。当前目标表 CSV/XLS/API、身份要求、费用和额度为 unknown。 | 使用政策对 GASTAT 公布且拥有权利的资料允许商业复用、改编和再发布，须标来源及变更；特殊条款、第三方权利和商标另计。目标 732410 是否有 HS6 × 伙伴三维可下载记录、最新完整数据期及再利用专条为 unknown。年度方法覆盖区间不证明其中每年有目标商品明细。 [年度方法](https://www.stats.gov.sa/en/w/methodology-and-quality-report-for-international-trade-in-goods-statistics-annual-4.1) [季度方法](https://www.stats.gov.sa/en/w/methodology-and-quality-report-for-international-trade-in-goods-statistics-quarterly-4.1) [月度方法](https://stats.gov.sa/en/w/methodology-and-quality-report-for-international-trade-in-goods-statistics-monthly-4.1) [统计数据库](https://stats.gov.sa/en/statistics-tabs?category=198787&tab=436332) [使用政策](https://stats.gov.sa/en/use-policy) |
| **越南 NSO 年度商品库及海关** | 年度库首页可选 1998–2024，进出口、HS 2/4/6 位显示长度、贸易国家或地区及金额单位为 USD、千 USD 或百万 USD。国家选择有“所有国家”，实际结果是 World 总计还是完整伙伴列表未核。2025 年月表覆盖完整日历年，官方标注初步，另有 2025 统计年鉴。两者不证明已有 2025 完整 HS6／HS8 × 伙伴微细系列。海关行政报关数据支持货物统计，NSO 公开口径为进口 CIF、出口 FOB。 | 年度库公开界面使用表单查询，未提交表单。官方统计网站公开表和出版物。目标行、当前 HS8、下载格式、API、认证、额度及费用 unknown。 | 数据表逐项核对发布版本、引用及商业再利用条款。国家级统计口径与正式关税分类分开。 [年度库](https://xnkhh.nso.gov.vn/) [国别月度进出口入口](https://www.nso.gov.vn/en/import-export/) [2025 月表](https://www.nso.gov.vn/en/data-and-statistics/2025/03/exports-and-imports-value-by-months-of-2025/) [统计年鉴](https://www.nso.gov.vn/default/2026/07/nien-giam-thong-ke-2025/) [计值脚注](https://www.nso.gov.vn/du-lieu-va-so-lieu-thong-ke/2026/04/thong-cao-bao-chi-tinh-hinh-kinh-te-xa-hoi-quy-i-nam-2026/) |
| **Vietnam Trade Portal**，越南贸易监管和海关资料 | HS8 税则、商品归类、法规、通关流程与措施。用于范围或合规证据。 | 公开网页。未确认国家年度统计数据库或 API，目标统计覆盖、费用、授权均 unknown。 | 核对原法规及适用日期，不从税则条目推断进口金额。 [官方门户](https://vietnamtradeportal.gov.vn/) [商品和程序示例](https://www.vietnamtradeportal.gov.vn/index.php?id=1290&page=7&r=site%2Fdisplay) |
| **World Bank WITS** | REST Trade Stats 公开文档是基于商品组、报告国、伙伴、指标和年份的聚合数据，文档从 1988 年起。TRAINS 服务的 HS6 端点主要提供关税，不能替代目标 HS6 双边贸易额。官网登录商品查询可查看 UN Comtrade 等来源的详细值量。可能出现同源数据或镜像，独立性需按原发布关系判定。 | REST 使用 JSON/XML、URL 和 SDMX；文档限定最多两个维度选择 All，且报告国及伙伴不可同时 All。实际目标数据、最新年份、API 鉴权／费额／速率和 Web 下载限制本轮未传输验证。 | 官方注册条款要求经 WITS 获得的 Comtrade 数据仅供内部使用，再分发须书面许可，并受来源许可约束。WITS FAQ 的历史数量说明不用于估算现行 Comtrade 原生 API 配额。 [REST 文档](https://wits.worldbank.org/witsapiintro.aspx) [FAQ](https://wits.worldbank.org/faqs.html) [注册条款](https://wits.worldbank.org/WITS/wits/registration/TermsAndCondtions.aspx) |

GASTAT 另有开发者门户，需注册账户、创建应用并取得认证 Key。门户描述开放指标、统计产品与批量接口能力，未证实目标 HS6 × 伙伴表已开放、可导出或如何计费。越南统计法要求如实引用并清楚注明来源。该义务与目标数据集允许的长期缓存、商业展示或批量再分发权分别核实。 [GASTAT 官方 API 门户](https://dp.stats.gov.sa/) [GASTAT 自建报表](https://database.stats.gov.sa/Build_Reports/main/home) [越南统计法第 58 条](https://www.nso.gov.vn/wp-content/uploads/2019/11/Lu%E1%BA%ADt-th%E1%BB%91ng-k%C3%AA.pdf#page=29) [越南现行合订本官方公报](https://congbao.chinhphu.vn/van-ban/van-ban-hop-nhat-so-37-vbhn-vpqh-469122.htm)

越南海关公布过 2025 年 12 月及全年累计的初步贸易表。省市汇总印证宏观发布覆盖至该年末，目标商品的 HS6／HS8 × 伙伴及最终修订记录仍为 unknown。 [越南海关 2025 年 12 月初步发布表](https://files.customs.gov.vn/CustomsCMS/TONG_CUC/2026/1/7/2025-t12-4%28ta-sb%29.pdf#page=1)

## UN Comtrade 访问档与统计口径

| 档位 | 认证 | 公开限制 | 付费标价 |
| --- | --- | --- | --- |
| 匿名 Preview | 无账号及密钥 | 每请求最多 500 行、一个期间及一个商品。官方对照表每秒 1 次，匿名日额度 unknown，拥挤时可调整限流 | 0 |
| 免费注册 Basic Individual | 注册后取得订阅 Key。优先使用 `Ocp-Apim-Subscription-Key` 请求头 | Data API 每请求最多 100,000 行，500 次/日，1 次/秒。Premium 才有 Bulk 和 Async；免费能使用的端点按账号权限 | 0 |
| Premium Individual | 订阅 Key | 最多 250,000 行/请求、5,000 次/日、5 次/秒。Bulk 及 Async 另有各自限制 | UN Shop 公示 USD 2,000/年 |
| Premium Institutional Pro | 订阅 Key | 最多 250,000 行/请求、日额不限、5 次/秒；Premium Async 最多 250 万行/任务，Bulk 为另一路径 | UN Shop 公示 Pro 1（非营利/学术）USD 6,000/年，Pro 2（私营/营利）USD 12,000/年 |

方案价与重分发许可费分别核算，商业报价 unknown。本轮未采购、未注册、未访问账户或 Key 接口。 [API 文档](https://comtrade.un.org/en/api-docs) [我的 API 门户](https://comtrade.un.org/en/api-portal) [方案](https://comtrade.un.org/en/subscriptions) [详细限额](https://uncomtrade.org/docs/subscriptions/#account-types) [匿名限流说明](https://uncomtrade.org/docs/what-is-data-preview/) [UN Shop 公示价](https://shop.un.org/databases#Comtrade)

- **频率与身份。** Preview 路径的 C 为货物、A 为年度、HS 为请求分类。正式定义的查询参数为 period、reporterCode、partnerCode、cmdCode、flowCode。UNSD 代码确认 VN 704、SA 682、中国 156；Comtrade 查询的伙伴 0 为 World，不套用 M49 区域码 001，M 为进口。X 出口、RX 再出口和 RM 再进口是不同流向。 [接口说明](https://comtrade.un.org/en/api-docs) [官方代码表](https://comtrade.un.org/en/reference-tables) [UNSD M49](https://unstats.un.org/unsd/methodology/m49/overview/) [聚合代码](https://uncomtrade.org/docs/data/) [流向](https://uncomtrade.org/docs/trade-flows-in-un-comtrade/)
- **汇总与伙伴角色。** 官方查询说明将第二伙伴作为托运或目的地区。0 表示未按第二伙伴细分，海关 `C00`、运输方式 `0` 分别表示全类汇总。预览接口的示例有这些输出字段，公共 Preview 参数表没有列出对应筛选器，不在本次请求增加它们。实际资料应读取行的角色、代码及各国发布说明，保持进口原产、托运／转运、出口目的地、总计和其他伙伴分类分离。不能从示例推断本次无行响应的聚合结果。 [接口说明](https://comtrade.un.org/en/api-docs) [报告国和伙伴](https://uncomtrade.org/docs/reporters-and-partners/) [发布说明](https://comtrade.un.org/en/publication-notes)
- **金额、数量、重量。** 金额一般按 Comtrade 统一美元口径，仍保存币种证据和数据集计值。`primaryValue` 优先使用可得的 CIF，缺失可用 FOB，所以仅识别金额字段不能证明两条金额同估值。用于比较的 World 与中国记录必须具有一致估值。保留原 CIF／FOB、主要和备用数量与单位、净重、毛重及估算标识。无法识别单位、实际零与占位零未区分、无拆分或口径不明时不产出派生数字。 [估值说明](https://uncomtrade.org/docs/trade-valuation/) [贸易数据扩展字段](https://uncomtrade.org/docs/which-new-data-items-have-been-added-to-un-comtrade-datasets/) [编制方法](https://uncomtrade.org/docs/compilation-methodology/) [数据界面和关税线金额](https://uncomtrade.org/docs/content-of-data/)
- **分类与修订。** HS as reported 使用报告方提交的 HS 版次。行中保留实际 `classificationCode`、`isOriginalClassification` 及要求的 `classificationSearchCode`。转换可能改变商品范围与时间序列边界，关税线与转换后的汇总记录使用不同数据集身份。发布日、贸易制度、估值及伙伴规则以数据集发布说明为准。国家供数、初报及修订无统一发布日期；平台通常只在线提供最近版，项目需要合许可的修订标识、哈希和留档策略。 [分类选择](https://uncomtrade.org/docs/data/) [发布说明及覆盖](https://uncomtrade.org/docs/metadata/) [处理及修订](https://uncomtrade.org/docs/un-comtrade-data-pipeline/)

## 商品范围与 2024 样本

不锈钢厨房水槽对应国际候选 HS6 **732410**。UNSD 的 HS 2017 与 WCO HS 2022 第 73 章均含不锈钢水槽和洗面盆，覆盖范围为 **broader**，不能区分厨房用途。花岗岩、水泥复合或陶瓷水槽及单独配件不在该子目所描述的材质与商品范围。本轮未取得任何记录，实际生效数据分类、原始／转换、统计覆盖、是否按 HS6 汇总和公布日期均 unknown，人工确认仍为 pending。2024 为指定的完整日历窗口。 [UNSD HS 2017](https://unstats.un.org/unsd/classifications/Econ/Structure/Detail/EN/2089/732410) [WCO HS 2022 第 73 章](https://www.wcoomd.org/-/media/wco/public/global/pdf/topics/nomenclature/instruments-and-tools/hs-nomenclature-2022/2022/1573_2022e.pdf?la=en#page=6) [WCO 版本对照说明](https://www.wcoomd.org/en/topics/nomenclature/instrument-and-tools/hs-nomenclature-2022-edition/correlation-tables-hs-2017-2022.aspx)

越南政府法规附录列过 `7324.10.10` 厨房水槽及 `7324.10.90` 其他，说明国家税则可进一步细分。仓库种子 `73241010` 保持候选。法定子目含义、目标选定年度适用税则、上游是否发布该 HS8 数据及伙伴维度分别验证，本轮不将该种子标记为官方数据已确认。 [越南政府公报 31/2022/TT-BTC 附录](https://congbao.cdnchinhphu.vn/CongBaoCP/VanBan/2022/6/37431/41038-1-2022545-54631-2022-tt-btc.pdf#page=16)

## 许可与产品开关

联合国发布的正式许可要求结合数据使用及再分发说明使用。限定同一机构工作人员开展本机研究、分析和证据留档，原始数据的长期留存期、外部托管及备份权利待核。对外产品默认关闭原始数据分发。保留数据集、采集时间、指标口径与来源标注 `Source: UN Comtrade`，并检查第三方或特殊数据集的额外限制。 [正式许可](https://comtrade.un.org/en/license-agreement) [政策及内部使用](https://uncomtrade.org/docs/policy-on-comtrade-data-use/#internal-use) [再分发实务](https://uncomtrade.org/docs/re-dissemination-of-data/#practical-application-on-re-using-comtrade-data)

| 使用方式 | 当前判断及产品限制 |
| --- | --- |
| 本机内部开发 | 允许按机构内部研究与处理范围留存少量证据。未经确认不转出原始数据。 |
| 私有产品测试 | 同一机构内部按上行。外部试用、云端共享或 NDA 下转交需另核受众和条款。 |
| 免费用户访问 | 无间接变现的免费可视化及分析有豁免。免费原始提取／流式有至多 100,000 条边界，超过须核验有效订户及相关条件；本轮不启用下载。 |
| 收费报告 | 官方实务说明对少于 100,000 条原始记录的小库有条件豁免，或可使用实质衍生分析。按产品或数据库存放的原始记录总数计算，恰好 100,000 条不属于该小库豁免。 |
| 收费仪表板 | 同上，广告、赞助、捆绑等间接变现也按商业判断。账户访问授权不能作为再分发授权。 |
| 用户导出 | 原始行和衍生指标分开评估。免费额度、订户验证或收费提取条件按实际用途审核。收费报告／仪表板豁免不能自动覆盖原始数据包导出。 |
| 对外商业 API／流式 | 小库豁免不适用，商业数据接口需单独核对并取得分发安排。确切费用 unknown。 |

跨年增长、份额等可复算的真实衍生指标可按实质转换流程评估，附带的原始行继续受原许可约束。筛选、排序、透视、改字段名、格式转换及舍入只是表示变化。UN Shop 及 Help Center 的旧案例与当前实务／FAQ 对 Premium 前置条件、记录阈值表述和许可收费存在差异。上线前向数据方书面核对适用版本、精确阈值、商业产品范围、费用、留存、外部托管与导出权。本轮未向数据方发送消息。 [再分发政策及案例](https://uncomtrade.org/docs/re-dissemination-of-data/) [UN Shop 条款](https://shop.un.org/databases#Comtrade)

## 选择与预算估算

1. **优先 UN Comtrade 注册免费档的单一 Adapter。** 原生年度货物接口的维度及可追溯性适合首批目标。匿名限流和零行意味着应先用合成样本完成接口边界，再拟独立授权、在选定报告国年度校验发布说明、总计和伙伴数据。免费 Key 待授权申请，无授权时保留本地固定样本工作流。
2. **次选及补充渠道。** 先用 GASTAT 的 HS × 伙伴年／月表和越南 NSO 年度查询各自复核国家统计。若 Comtrade 缺行，且能够核实粒度、口径和许可，次选该国统计机构的合许可表导出。初期人工取得并审核表格、公布期和修订说明，API 与规模导入另验。WITS 可核对聚合趋势及同源数据，待目标 HS6 返回与许可确认后再评估程序化接入。各渠道与 Comtrade 同一报告方、期、原表映射可能属于同源。
3. **请求与免费规模。** 建议每市场每年起始 2 个数据 GET，显式 World 与伙伴集合分开，明确分页边界。每个报告国年度首次最多另预留 2 个覆盖／发布说明请求，实际分组、授权和可用路由待验证。一年冷启动按 4 次、元数据缓存命中按 2 次、三年冷启动按 12 次。仅按 500 次/日理论上限分别约 125、250、41 个市场任务。已发生的 429 表明配额并非 SLA，实际须给分页、共享配额和限流留余量。拒绝不完整伙伴分页上的全市场份额或排名。
4. **缓存。** 以 Provider、发布数据集、实际商品版次、报告期、流向、伙伴角色、海关和运输维度规范化键去重，保留发布版本与原始哈希。区分查询缓存和统计逻辑身份；同一发布修订不因重复请求增加来源。短期缓存 `no_records` 与错误，保持不可用原因及冷却信息。分发关闭期间以合许可的最小证据留存，之后再按来源声明控制留存与导出。

| 成本项目 | 当前 | 后续预算口径 |
| --- | --- | --- |
| 专业数据 API | 两次匿名请求，无付费 | 免费 Key 日额及并发；Premium 另列、无采购；实际合格覆盖 unknown |
| 市场搜索 API／网页抓取 | 0 次 | 统计数据独立预算，网站渠道证据另计；现有产品价未核，unknown |
| 模型 | 0 次 | 确定性计算无需模型；解释层模型计价与权限独立，unknown |
| 存储 | 两份原始响应共 141 字节，另有回执和日志 | 按记录及原始体积、保留期、修订率、加密与备份估算，规模及费用 unknown |
| 商业再分发 | 未授权、未采购 | 按使用方式、原始记录总量和受众核价，费用 unknown |

官方文档读取与贸易请求分别记账。本页引用的说明、方法、索引、法规及政策属于文档查阅；未查询 GASTAT Tableau 数据、越南表单或 WITS 数据 API，未下载贸易数据集。真实请求仅有[本轮验收](recon-m3-4-1-acceptance.md)列明的两次 Comtrade 匿名预览。
