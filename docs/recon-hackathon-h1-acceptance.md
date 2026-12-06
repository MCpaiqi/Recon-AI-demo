# Recon-AI Hackathon-H1 市场情报报告验收

2026-12-06（香港时间）。H1 工程验收通过，停在独立审查。沙特不锈钢厨房水槽报告可以查看专业贸易统计。公开模式使用合成演示数据，本机内部模式使用经过离线重算的已保存资料。真实数据覆盖 2022 年和 2024 年，2023 年缺失，2024 年伙伴数据获取失败。

## 用户可操作功能

- 在市场调研中选择现有沙特、不锈钢厨房水槽报告后，报告摘要旁展示国家进口统计。支持用 `/?marketReport=<报告 UUID>#research` 按 ID 只读打开保存的报告。报告历史切换及刷新重新绑定当前报告 ID，异步过期的响应会丢弃。原报告的商业证据、原文引文、来源归属和人工审核仍由原模块提供。
- 三个年度分别显示 World 进口金额、中国原产伙伴金额与份额、同比状态。金额采用可读千位分隔，完整精确十进制保留在 `data[value]`。离散金额条共用刻度，2023 年没有零值占位或跨缺口连线。同比、两间隔 CAGR 和份额百分点变化因缺年仅显示原因。
- 原报告 API、缓存、版本链和 `market-report-v14` 保留。独立端点为 `GET /api/market-research/<id>/trade-statistics`，只读取仓库中精确校验过的报告。规范化产品词表必须匹配 `stainless_steel_kitchen_sink`，国家必须为 `SA`。投影范围为 HS6 732410 不锈钢水槽及洗面盆、`broader`、2022–2024 年。统计范围比厨房水槽产品更广。
- 详情展开显示 UN Comtrade、GASTAT、实际 H6、CIF USD、一般贸易、原产国伙伴、前后目录观察等级、实际取证时间及归档、行、字段证据 ID。合成演示不会显示这些真实来源和行定位。

## 两种使用模式

| 模式 | 运行与访问 |
| --- | --- |
| 公开 Demo | 默认读取明确标识的合成样本。任何请求头都不能把默认路径切换为内部数据。演示值没有真实来源标识、正式分析 ID、真实快照标签或真实伙伴 HTTP 状态。 |
| 本机内部研究 | 服务端同时收到绝对 `RECON_TRADE_ARCHIVE_ROOT` 和高熵 `RECON_TRADE_INTERNAL_TOKEN` 时，只监听 `127.0.0.1`。显式 `?mode=internal` 需要同源本机请求及 Bearer 令牌；拒绝转发请求、异源请求和错误或缺失令牌。工作区令牌不写入前端存储，输入提交后清除。只有真实报告才可以匹配真实分析。 |

内部响应为 `private, no-store`，客户端用 `no-store` 并拒绝重定向。内部读取失败时显示错误，返回公开演示需明确操作。真实值不进静态资源、共享缓存、公开接口、用户导出、商业 API 或第三方模型。页面取消了原外部字体加载，保持本地字体栈。

### 本机使用

先在 H1 工作树运行零网络准备命令，指定本机保存历史档案的根目录。

```powershell
$env:RECON_TRADE_ARCHIVE_ROOT = Join-Path $env:LOCALAPPDATA 'Recon-AI'
node scripts/prepare-h1-trade.mjs $env:RECON_TRADE_ARCHIVE_ROOT
$env:MARKET_RESEARCH_DATA_DIR = Join-Path $env:RECON_TRADE_ARCHIVE_ROOT 'market-acceptance/m3-3-r3-2-2026-12-05/reports'
$env:MARKET_RESEARCH_MAX_SEARCH_CALLS = '0'
$env:MARKET_RESEARCH_MAX_PAGE_REQUESTS = '0'
$env:MARKET_RESEARCH_MAX_MODEL_REQUESTS = '0'
```

在启动进程的环境中设置独立的 `RECON_TRADE_INTERNAL_TOKEN`，使用 32–128 个字母、数字、下划线或连字符组成的随机令牌。执行 `npm start` 后，从本机 `http://127.0.0.1:3000/?marketReport=af661d4e-c3cf-403c-96cb-fe5a4de73f53#research` 打开已保存的沙特报告。展开「本机内部模式」并输入同一个令牌。不要将内部监听地址通过转发公开。只做公开演示时，使用隔离的演示报告目录并省略内部配置。

## 缺陷修复与真实重放

- 独立规范校验码解析接受正数、负数及零，保留原始十进制符号和字面量。真实 2023 年目录回放精确取得 `-113304547`，无符号的 datasetCode、reporterCode 保持原规则。2023 年仍无商品统计行，发布证据仍为 `unknown`。
- v2 在发放明确伙伴年度指标前检查计数异常、分页标识、行数到限和额外切片。异常响应原始记录与诊断保留，受影响的金额、份额及其跨年派生值不可使用。同一伙伴冲突继续隔离，全部伙伴查询的局部观察维持既有覆盖标准。
- v1 的归档和历史执行顺序仍按原算法重放，包含当时因无符号校验而跳过 2023 年统计的门槛。原运行 `bb3ef58a-8b3f-4325-af9d-38283c3d8a06`、计划 `0a5590e84a9aacd0eb8b3b4749d565836f0739eae5259790844c7299870a3fe6`、分析 `ccd6994b0a6ab9efc9aae790a150fbf77a0e64620f021970794244753b1330cf` 和 R1／R2 原始证据经授权、认领、预留、结果与原字节的联合校验。
- 新 `market-trade-analysis-v2` 分开存放于 `%LOCALAPPDATA%\Recon-AI\hackathon-h1-trade\market-statistics-analysis-v2\live`，内容 ID `aa84a1c18fa2d1436ffce64a1ecf5f98635db156a827ce556b7703dc2a807c18`。新进程深度重算并准确回读。内部接口读取前重新核对旧分析、授权、回执和 v2 重放，GET 不写档案。
- 2022 年两条明确伙伴切片继续通过，金额精度及字段证据保留。2024 年指标仍来自历史 R2 快照。两年均为 `available_with_limitations`，证据为 `observed_stable_catalog`，`confirmedReleaseId=null`。2024 年全部伙伴数据明确显示「HTTP 400 获取失败」，来源是正式槽 11 的发送预留及结果，未使用旧分析的 `ALL_DETAIL_NOT_RUN` 作页面文案。全国伙伴排名仍不可计算。

## 验收与截图

| 检查 | 结果 |
| --- | --- |
| A 有符号校验码 | 2023 真实目录离线重放为 `-113304547`；不改变年度无统计行的状态。 |
| B 双伙伴切片 | 计数不符、分页、触顶、额外伙伴四种反例均拒绝确定性指标；同切片冲突及全部伙伴子集规则继续通过。 |
| C 真实金额与历史兼容 | 2022 本轮与 2024 历史证据保留原金额、值类型及字段引用；v1、v2 独立重读及抗篡改用例通过。 |
| D 报告绑定 | 保存报告按精确 ID 读取，正确产品别名匹配。其他产品或国家返回无统计，公开和内部模式分别核验。 |
| E 缺失、失败及历史 | Chromium 显示 2023 缺口、2024 R2 历史快照和伙伴 HTTP 400；刷新、历史回读和来源展开通过。 |
| F 数据隔离 | 默认合成、禁用内部模式、错误令牌、非回环、同站跨源、代理头、无权限和读失败均经过检查。浏览器仅访问本机，未观察对外 HTTP 请求或页面写请求。 |
| G Chromium | 实际 Chromium 156.0.8078.4 在 1440px 和 390px 运行公开 Demo 与真实档案内部模式，通过。 |
| H 回归 | Node.js 24.14.0 全量 `npm test` **743 项通过，0 失败，0 跳过**，含原有 722 项和显式真实档案 opt-in。Node.js 18.0.0、24.14.0 市场统计和报告 UI 定向各 **107 项通过**。既有市场报告、潜客发现和企业档案 Chromium 回归通过。 |

额外运行的企业批次 Chromium 回归在「停止后已发送条目数」断言得到 2，断言预期 1。用相同 Chromium 和命令在批准基线 `44f1e155ce6dd584eeabf2af1228796d5f7c36e5` 独立复现同一失败。H1 保留该断言及批次业务实现。这项既有浏览器检查仍未通过。

重跑原档案定向测试时，令 RECON_H1_TEST_HISTORICAL_ROOT 指向本机 trade-acceptance 目录。真实 Chromium opt-in 的 RECON_H1_OPT_IN_ARCHIVE_ROOT 指向本机 Recon-AI 根目录，RECON_H1_SCREENSHOT_DIR 指向仓库外截图目录。

截图保存在本机 `%LOCALAPPDATA%\Recon-AI\hackathon-h1-verification\screenshots`。内含真实金额的内部截图只留在本机。

| 实际页面截图 | SHA-256 |
| --- | --- |
| `internal-local-only-1440.png` | `3a709fa02edb638c29f4d1827bfaf445e47b019dbaf856b9f034a19fd733a6ab` |
| `internal-local-only-390.png` | `ff0e413ee785e85b6a9bad3e5a24d0a51a5d54c4129eded913c5c5dd1f7bde30` |
| `public-demo-1440.png` | `314e7d956b0f10d846d1633ed491cd17a291ae38088bf67040f388b8a44ce88f` |
| `public-demo-390.png` | `58b9773c696eed5fa73856410ea41474a70e87fb82ee8655c3f44368824dbd0e` |

## 保护与黑客松交接

- 从 `codex/recon-m3-4-3` 批准 SHA `44f1e155ce6dd584eeabf2af1228796d5f7c36e5` 创建独立工作树 `codex/recon-hackathon-h1`，开工时工作树干净，实际远端 `main` 为 `67e6bd24dff69be79395942de10ee036b98ec64b`。无需新依赖，锁文件保持原样。
- 历史哈希核对覆盖 M3.4.1 预览 17 文件、首轮阻塞 9 文件、R1 22 文件、R2 14 文件、M3.4.3 正式 39 文件及全部历史市场和模型验收、原工作区 64 个保护路径。M3.4.3-LIVE 清单 SHA-256 为 `3431860c686a7a0ddaf26d4efb41f70ce370e1d9d302fcfe56a9217004aa2e81`。原市场报告与当前 Provider 配置未修改。
- 本轮真实贸易 API、搜索、商业网页采集、模型调用、市场研究 POST 均为 **0**。无需等待 2023 年补齐数据才能审查 H1。H2 可从当前报告上下文接口接收 `reportId`、`context.countryCode`、`context.productId`、`context.product`，进入现有潜客发现表单时由用户确认。H1 没有启动潜客采集，也没有加入尚不可用的入口。
- 公开黑客松展示可继续使用合成样本。外部展示实际数值、图表或截图前，需确认 UN Comtrade 和原报告机构的许可条款覆盖相应展示方式、受众、归属及可能的导出用途。当前真实数据仅限本机内部研究。 [UN Comtrade 数据使用政策](https://uncomtrade.org/docs/policy-on-comtrade-data-use/)

| 维度 | 状态 |
| --- | --- |
| 工程验收 | `verified`，额外的批次停采浏览器断言存在已复现的基线失败 |
| 真实数据覆盖 | `partial_internal`，2022 年和 2024 年可复算，2023 年缺失，2024 年伙伴请求失败 |
| 公开演示资格 | `demoQualification=not_qualified` |
| 人工确认 | `humanConfirmation=pending` |

本轮只交付 H1，未合并 `main`，未开始 H2。
