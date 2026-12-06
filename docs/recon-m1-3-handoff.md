# Recon-AI M1.3 交接

## 基线和范围

从 fetch 后的 `origin/main` 提交 `150ba312a0c7048f99a7782eaa95f05c07161496` 开始。该提交包含 M1.2 验收提交 `9a6daa6bd3ca1acbd47ad3ef7ae14fee8ef6aef1`，两者代码树相同。已有的本地 `codex/recon-m1-3` 仅指向旧验收点，已在独立工作树安全快进。原工作区的 `.gitignore` 未暂存改动和 `docx/` 原始材料留在原目录。

## 索引与证据

- `JsonCompanyIndex` 在同一个 JSON 文件中按 `live`、`fixture` 和未指定模式保存独立命名空间。同进程中同路径的写入串行执行并原子替换文件。v1 `companies` 保留为历史输入，缓存命中时逐条按规范记录来源、事实引用、贸易观察和旧链接过滤。用户证据保留 `user` 标记，缺规范证据的旧条目只可作为待核验候选。
- `fromCache`、`lastAccessedAt` 和兼容的 `company_index` 来源标记只描述缓存访问。旧缓存时间在独立外部来源中核对，缺失时维持未知。缓存命中不会提高时效或来源分。原证据、联系 ID 及原始时间随可归属材料保留。
- `recallTerms`、`recallHsCodes` 和旧索引词用于候选召回。所在地、办事处、进口国和服务或出口市场使用现有国家规范化规则。最终商品、HS、国家和资格进入现有范围判断。历史产品提示和比例清除后才按本次证据计算，明确低名称置信度仍受筛选。
- 历史贸易观察重新按当前国家和商品判断。只有对应的原报告份额进入本次数量与金额。同行使用 Provider 和源记录 ID 计量一次。缺源记录 ID 时比较已保留的报告内容，区分同日同 URL 的两份不同记录。旧 Trade ID 保持引用语义。未分配总量仍可回查，缺少明细时目标统计为未知。

## 查询记录与预算

- `queryPlan` 保存 `id`、`phase`、`query`、`language`、原策略 `stage`、`purpose` 和补全 `candidateRefs`。补全在实际生成时追加。原 `searchQueries`、`searchObservations` 保留。
- `queryExecutions` 按计划 ID、Provider 和尝试记录 `succeeded`、`failed`、`skipped`、原返回数、原因、错误码、可知的 HTTP 状态与时间。成功空结果为 0。未调用或失败且无可靠条数时为 null。阶段选词上限使用 `stage_limit`。
- `budgetUsage` 保存生效配置、`used.search/page`、开始和绝对截止时间、实际截断原因、页面尝试及并发峰值。页面诊断的 URL 保留主机和路径。已用完额度且没有下一项被拒绝时，结果没有预算缺口。

| 服务端环境变量 | 默认值 | 口径 |
| --- | ---: | --- |
| `LEAD_DISCOVERY_MAX_SEARCH_CALLS` | 24 | 初搜与补全共用。一次 Provider 查询尝试消费一次，失败也计数。当前搜索适配器无自动重试。 |
| `LEAD_DISCOVERY_MAX_PAGE_REQUESTS` | 40 | 实际开始 DNS 或连接时扣减，每个需要新获取的重定向跳分别计数。一项尝试可能在 HTTP 发出前失败。缓存、共享在途文档、预检拦截和取消的待排任务不计数。 |
| `LEAD_DISCOVERY_PAGE_CONCURRENCY` | 3 | 同一 run 的总抓取并发。 |
| `LEAD_DISCOVERY_PER_HOST_CONCURRENCY` | 1 | 按规范化 hostname，共用同主机各端口的许可。 |
| `LEAD_DISCOVERY_ACTIVE_TIMEOUT_MS` | 180000 | 从 `discover` 入口开始的主动执行期限。Provider 自身较短的超时继续生效。 |

搜索和抓页的 0 值表示禁止相应获取。可信调用方可传一次运行专用的 `deps.budget` 或 `deps.signal`。搜索以及每次页面获取分别扣减各自额度。模型、国家 HS 和贸易受相同主动期限约束，沿用其自身调用策略和更短超时。

DNS 迟到结果不能启动连接。默认 HTTP 传输会中止在途请求与正文流。重定向释放上一跳许可后按目标主机调度。初搜、补全和同轮重定向共用已取得的文档或在途获取。网络完成顺序与提取、补全归属、归并顺序独立。期限或取消后使用已取得的数据完成本地处理和保存。HTTP 客户端断开同样会触发取消。

## 行为验收

| 编号 | 固定样本的输入与结果 | 定向入口 |
| --- | --- | --- |
| A1 | 注入召回水槽企业后改查钢螺栓，商品和 HS 两个分项均为 0，旧正向提示清除。改回水槽后证据仍支持 `verified`。 | 索引 |
| A2 | v1 索引有两次缓存访问的时间差异。重读、回写后仍使用 `2025-02-07T12:30:00Z`，时效 0 分、来源 2 分，证据 ID 和原文相同。 | 索引 |
| A3 | 同一 Harbour 贸易企业连续两次取得同一批行，返回同一企业 ID 和 1 笔水槽、50 USD。第三次无新贸易响应仍可复用。补充样本中，同日同源 URL 且没有源记录 ID 的两笔各 50/70 USD，复用后仍为 2 笔、120 USD、2 家供应方。明确低名称置信度 0.1 继续淘汰。 | 索引 |
| A4 | 同身份 live/fixture 并发写入后各自可读。混合记录及规范证据表外的孤立 fixture 贸易行不进入 live 结果，原 `user` 联系引用保留。无规范证据的老条目保持 `exploratory`。 | 索引、运行时 |
| A5 | 无旧索引国家提示的中国总部企业仍通过越南办事处召回。仅出口越南的对照仍为国家关系 `mismatched`，已证实进口国的越南贸易企业保留。M1.2 不明确的办事处证据仍为 `unknown`。 | 索引、运行时 |
| A6 | 改查袜子后只计同一企业的 70 USD 袜子行。混合汇总保留为 `unallocated`。另一条混合报告原有 100 笔，改查袜子只取明确的 4 笔、90 USD，水槽对照为 3 笔、150 USD。只有历史汇总的旧索引目标额度保持 null。 | 索引、贸易证据 |
| B1 | 两个 Provider，初搜后补全。三次配额实测三次调用，第四次因搜索预算跳过，候选引用可从执行回到计划。 | 预算 |
| B2 | 成功零返回是 0，HTTP 200 业务错误和预算跳过为 null。执行记录保留业务错误码，未启动的条目没有起止时间。 | 预算、运行时 |
| B3 | 两个同时启动的 run 各使用一次额度，均达到有效空结果，额度恰好使用完毕时无缺口。借入预算的运行沿用开始前已消耗的一次调用。 | 预算、运行时 |
| C1 | 两条文档和两阶段搜索只消费 1 次页面额度及 2 次搜索额度。保留未抓到页面的搜索摘要，补全中的同文档不重复计数。静态私网 URL 拦截未消费，实得 429 记录为失败。 | 预算、抓取安全 |
| C2 | 六个实际页面获取，覆盖同主机不同端口及跨主机重定向。两次实测总峰值 3、同主机峰值 1。重定向目标和另一初搜命中复用同一次获取。 | 预算 |
| C3 | 可控 DNS、连接和 200/429 慢正文分别受限。迟到 DNS 后连接数为 0。真实回环 HTTP 慢正文在截止时关闭 socket，保留 200 状态。取消会停止待排队列且保留已取页面。 | 预算、抓取安全 |
| C4 | 模型响应停滞后只见一次 Responses 尝试。贸易第二页中止后保留第一页且未重试。国家 HS 停滞后，后续 HS、贸易、搜索和页面均未启动。 | 预算 |
| C5 | 反转模拟响应时间，企业 ID、公司与联系归属以及逐值来源集合一致。 | 预算 |
| D1 | 截断有可用企业为 `partial`，零额度和期限先到且无可用输出为 `unavailable`，两次成功零返回为 `empty`。模型本地回退的原有诊断继续独立。 | 运行时 |
| D2 | 本机 POST、磁盘 JSON、GET 和认证审核后 GET 保持一致。旧 run 缺省新增记录，原 ID、评分、拒绝状态和旧引用可回读。断开原 POST 客户端后停止在途调用，仍保存带 `cancelled` 的本地结果。 | 运行时、浏览器 |

## 本机 HTTP 实测摘录

固定样本开启搜索 1 次、抓页 1 次上限。与 JSON 文件及 GET 逐值比较，认证审核 PATCH 仅改变目标 Lead 的审核字段。

以下摘录保留 POST 中的实际字段值。相同 run 在磁盘 JSON 和首次 GET 中逐值相等。审核后再次比较磁盘和 GET，Lead `76cfa81d-b79e-4d83-aa43-a16ed8c7a04d` 的 `reviewStatus` 为 `rejected`。

```json
{
  "ok": true,
  "run": {
    "id": "c3970ca5-2c21-4a91-9382-9ec3e2c496c3",
    "resultStatus": "partial",
    "queryPlan": [
      {
        "stage": "broad",
        "language": "vi",
        "query": "\"chậu rửa bát inox\"",
        "productTerm": "chậu rửa bát inox",
        "id": "initial:1",
        "phase": "initial",
        "purpose": "broad"
      }
    ],
    "queryExecutions": [
      {
        "queryId": "initial:1",
        "phase": "initial",
        "stage": "broad",
        "provider": "serpapi",
        "attempt": 1,
        "status": "succeeded",
        "resultCount": 4,
        "reason": null,
        "errorCode": null,
        "httpStatus": 200,
        "startedAt": "2026-12-02T10:31:51.993Z",
        "completedAt": "2026-12-02T10:31:51.997Z",
        "durationMs": 4
      }
    ],
    "budgetUsage": {
      "used": {
        "search": 1,
        "page": 1
      },
      "reasons": [
        "search_budget_exhausted",
        "page_budget_exhausted"
      ],
      "pageConcurrencyPeak": 1,
      "perHostConcurrencyPeak": 1
    },
    "evidenceRecords": [
      {
        "id": "ev_882c09ad-13c5-4fd6-a0f6-4a024c59550d",
        "sourceUrl": "https://www.vietsink.vn/products/kitchen-sinks",
        "retrievedAt": "2026-12-02T10:31:51.996Z",
        "origin": "fixture"
      }
    ],
    "companies": [
      {
        "id": "company_f4f5851cfa6765759a8bd9b0"
      }
    ],
    "leads": [
      {
        "id": "76cfa81d-b79e-4d83-aa43-a16ed8c7a04d",
        "companyId": "company_f4f5851cfa6765759a8bd9b0",
        "reviewStatus": "pending"
      }
    ]
  }
}
```

## 执行验证

| 检查 | 命令、版本与结果 |
| --- | --- |
| 锁文件安装 | `npm ci --offline --no-audit --no-fund`，npm 11.9.0，退出 0，锁文件保持原样。 |
| 索引 | `node --test test/lead-discovery/company-index-reuse.test.mjs`。基线新增首批 3 个测试均按预期失败，原 R2 3 个对照通过。最终通过 11 项，包括审查补充的无源行 ID、孤立 fixture 贸易观察、旧访问时间和混合分项。 |
| 预算和抓取安全 | `npm run test:discovery-budget` 最终 13 项通过。初次回放 B 的 3 项及 C 的 6 项按预期失败。`node --test test/lead-discovery/page-fetcher-security.test.mjs test/lead-discovery/company-enrichment.test.mjs test/lead-discovery/trade-data-provider.test.mjs` 通过。 |
| 贸易证据 | `node --test test/lead-discovery/trade-evidence.test.mjs` 的 82 项回归通过，涵盖 M1.2 商品范围、未分配报告和精确分项。 |
| 本机运行时 | `node --test '--test-name-pattern=^M1.3 D' test/runtime/capability-state.test.mjs` 的 5 项专项结果纳入全量运行，含真实回环 HTTP、兼容历史 run 和客户端断开。运行时全套 59 项通过。 |
| 全量回归 | Node.js 24.14.0、npm 11.9.0，`npm test` 退出 0。含计数报告的 259 项全部通过。 |
| 运行时下限 | Node.js 18.0.0 直接执行 `npm test` 对应的 31 个入口。最终全部退出 0。复验覆盖旧 Fetch 对 HTTP 错误的响应体取消，适配器通过请求自己的信号停止传输并保留状态。 |
| 浏览器 | `npm run test:discovery-browser`，Chrome 158.0.8127.37、Playwright 1.64.1，退出 0。1440px、390px 各四组。原历史与拒绝、M1.2 身份和所在地对照通过，新增截断与缓存来源详情也通过。无页面溢出、脚本错误或旧详情补全请求。 |
| 变更检查 | 28 个改动的 JavaScript/MJS 文件通过 `node --check`，`git diff --check` 和 `git diff --cached --check` 通过。原工作区 `.gitignore` 和 `docx/` 共 12 个文件的 SHA-256 与开始时一致。 |

## 变更位置与验收边界

- 索引与匹配涉及 `storage/json-company-index.js`、`storage/indexed-company.js`、`company-deduplicator.js`、`company-qualifier.js`、`lead-scorer.js`、`trade-data-runner.js`、`trade-observation.js` 和 `importer-aggregator.js`。
- 获取控制涉及 `engine.js`、`run-budget.js`、`page-scheduler.js`、`page-fetcher.js`、初搜与补全 runner、模型和贸易 Provider、国家 HS runner、`server.js` 及发现路由。沿用现有 JSON 保存与审核入口。
- 新增或扩展索引、预算、本机运行时和真实 Chromium 回归。预算脚本纳入默认 `npm test`。

默认预算仍待真实流量校准。内置传输已验证取消，注入的 Provider 负责按传入信号停止其自己的底层调用。真实 Provider、部署、人工企业归属和联系可达性仍待验收。本阶段交付后停在 M1.3 等待审查。

## M1.3 审查补修 R1–R6

从审查提交 `51d94c49ca89ebed077d33540e2afc0c627cdacf` 在原 `codex/recon-m1-3` 隔离工作树继续。fetch 后本地与远端起点一致，暂存区和工作树均无改动。原工作区的 `.gitignore` 未暂存改动和 `docx/` 材料继续保留。

用原样便携包在审查基线复现，20 项中 9 项通过、11 项失败。失败数包含嵌套测试和无效 URL 的监听器清理。R1 的同组织重复是审查确认的本轮回归，名称变体是旧混合索引兼容边界。R3 和 R6 的边界在父版本已存在，缓存不再加分后 R3 的影响变为实际来源失分。

| 项目 | 实测触发、根因与修复结果 |
| --- | --- |
| R1 混合索引身份 | 同一 trade 组织的 live 和 fixture 观察写入 v1，原身份的合并引用在过滤时整组被丢弃。缓存加新响应从 2 家公司、2 条 Lead 回到 1 家、1 条，并保留原公司 ID。过滤后的名称变体从无候选恢复为已证实的 `Harbour Supply Ltd`，只读缓存亦成立。现按存留事实及来源逐项保留身份，只在支持另一值的引用确实被移除且剩下单一值时恢复对应冲突字段。组织 URI、关联官网及不同司法区、同集团不同主体对照通过。 |
| R2 无源记录 ID 的行 | 第一次报商品 A/B，第二次只重排为 B/A，第三次只读缓存。出货从基线 1、2、2 笔变为 1、1、1 笔，金额从 50、100、100 USD 变为 50、50、50 USD。商品、HS、供应方等无序集合仅在比较键中规范化，保留原报告及分项关系。重复同序仍只计一次。真实不同的 50/70 USD 两行仍合计 120 USD，等金额、不同供应方的两行仍分别保留。 |
| R3 无 URL 贸易来源 | Provider 与源记录 ID 可以溯源。删除了缓存存取对 URL 必填的依赖，来源比较包含 Provider。首次及三次只读缓存的来源分由 5、5、0、0 恢复为 5、5、5、5，同一源记录 ID 在不同 Provider 中保持独立。没有公开 URL 的样本保留 null，原证据和时效分一致。 |
| R4 DNS 后截止边界 | 注入时钟越过 run 期限或 Provider 较短期限再释放 DNS，网页和贸易的连接数均为 0。原生回环对照从基线 1 次请求创建、1 次 socket 分配降为 0、0。整个尝试按同一有效绝对时刻同步复核，期限内 DNS pinning 继续成立。预检计 0 次，已启动 DNS 计 1 次。交叉重定向、3/1 并发、在途关闭、429 正文状态均通过。五次无效 URL 请求的预算 abort 监听器从基线 0→5 改为 0→0。 |
| R5 最后一次模型截断 | 前两次模型规划成功，第三次仍在读正文时超时或取消。模型在观测到实际截断时报告原因，包装器返回本地结果之前已写入预算。只见三次 Responses 请求，原生回环 socket 关闭，保存一次。无后续 Provider 的引擎对照仍保留 `deadline_exceeded` / `cancelled`。有缓存企业的生产路由为 `partial`，带独立模型回退诊断。规划正常结束后时钟跨过期限的对照不产生补记。 |
| R6 部分无效搜索 | SerpAPI 返回带凭据的无效链接和一条有效命中。结果保留原返回数 2、有效摘要、执行诊断和运行缺口，不回显无效链接。仅隐私页可用时由错误的 `empty` 改为 `unavailable`，有效企业保留时为 `partial`。真正空数组仍为 `empty`，全无效仍为 `unavailable`，信息性警告独立保留。 |

### 本机 HTTP 保存和审核

用第 3 次模型请求持续读取、隔离混合 v1 索引且没有新搜索和贸易的两组样本执行。期限组 POST 的完整 run 与磁盘 JSON、GET 逐值相等。取消组客户端断开后从真实保存文件回读。两组均通过认证 Lead 审核，将目标状态更新为 `rejected`，执行原因、企业 ID、贸易原观察和证据时间均保持。审核后磁盘与 GET 再次一致。

```json
[
  {
    "scenario": "deadline_exceeded",
    "id": "ec96381f-9ab1-4bbc-bc9c-d8d8d9628cdd",
    "resultStatus": "partial",
    "modelMode": "mixed",
    "reasonCodes": [
      "SEARCH_PROVIDER_UNAVAILABLE",
      "DEADLINE_EXCEEDED",
      "MODEL_LOCAL_FALLBACK"
    ],
    "budgetUsage": {
      "reasons": [
        "deadline_exceeded"
      ],
      "used": {
        "search": 0,
        "page": 0
      }
    },
    "company": {
      "id": "company_b096f13a9b0087f6974b107d",
      "companyName": "Harbour Supply Ltd",
      "shipmentCount": 1,
      "totalValue": 50
    },
    "reviewedLead": {
      "id": "26521a85-6633-4ca0-906c-910c0abc2877",
      "companyId": "company_b096f13a9b0087f6974b107d",
      "sourceReliability": 5,
      "reviewStatus": "rejected"
    },
    "evidenceRecord": {
      "id": "ev_trade_78d3e1b6410796e566fe25a48f22dcf4",
      "sourceRecordId": "surviving-shipment",
      "retrievedAt": "2025-02-09T12:00:00Z",
      "origin": "fixture"
    }
  },
  {
    "scenario": "cancelled",
    "id": "8cb3031c-7e71-4404-967c-c74d7f7f335a",
    "resultStatus": "partial",
    "modelMode": "mixed",
    "reasonCodes": [
      "SEARCH_PROVIDER_UNAVAILABLE",
      "CANCELLED",
      "MODEL_LOCAL_FALLBACK"
    ],
    "budgetUsage": {
      "reasons": [
        "cancelled"
      ],
      "used": {
        "search": 0,
        "page": 0
      }
    },
    "company": {
      "id": "company_b096f13a9b0087f6974b107d",
      "companyName": "Harbour Supply Ltd",
      "shipmentCount": 1,
      "totalValue": 50
    },
    "reviewedLead": {
      "id": "50d2f8a5-9659-4fb9-a94d-81bb2152ef5e",
      "companyId": "company_b096f13a9b0087f6974b107d",
      "sourceReliability": 5,
      "reviewStatus": "rejected"
    },
    "evidenceRecord": {
      "id": "ev_trade_78d3e1b6410796e566fe25a48f22dcf4",
      "sourceRecordId": "surviving-shipment",
      "retrievedAt": "2025-02-09T12:00:00Z",
      "origin": "fixture"
    }
  }
]
```

### 复验

| 命令或入口 | 环境、快照及实际结果 |
| --- | --- |
| `node --test --test-reporter=tap` 联跑原复现包的六个 `.test.mjs` | Node.js 24.14.0。基线退出 1，9 通过、11 失败，0 取消和跳过。干净修复快照以相同文件复跑，退出 0，20 通过。 |
| `npm run test:m13-review` | 干净快照默认回归执行索引、传输、模型和搜索专项，共 25 项通过，覆盖原对照及 Provider 较短期限、独立来源、HS 和商品分项。 |
| `node --test '--test-name-pattern=^M1.3 R5' test/runtime/capability-state.test.mjs` | 2 项通过。实际回环应用和认证审核验证见上。两项同样包含在最终全量运行中。 |
| `npm ci --offline --no-audit --no-fund` 与 `npm test` | 从已暂存源码导出的干净快照，源码树 `ef0a5114421f7820de1cffaaf9e696f633631206`。Node.js 24.14.0、npm 11.9.0，两个命令均退出 0。计数报告合计 287 项全通过，其中运行时 61 项、贸易证据 82 项。 |
| Node.js 18.0.0 | 在相同快照直接执行 `npm test` 对应的全部 35 个脚本，全部退出 0。 |
| `npm run test:discovery-browser` | Chrome 158.0.8127.37、Playwright 1.64.1，退出 0。1440px、390px 各四组，覆盖历史及拒绝、企业身份和地点、截断及缓存来源。 |
| 语法和 Git | 对本轮改动的 JavaScript 文件执行 `node --check`，确认暂存源码与已验证快照一致，检查正文 JSON 摘录及 Git 差异。 |

生产改动集中在索引及企业身份、贸易观察与聚合、共享操作期限、模型停止通知和搜索缺口。仓库内的独立索引、传输、模型和搜索用例由 `npm run test:m13-review` 纳入默认回归。生产 HTTP 固定样本覆盖身份与模型停止的持久化。真实 Provider、部署和人工业务验收仍待完成，当前停在 M1.3 等待审查。

## M1.3 R1 税号司法区补修

2026-12-02（香港时间）。`codex/recon-m1-3` 的本地和远端起点均为审查基线 `bcff555584fd0df147dd546d93b5421fd7bdd9af`。

### 复现与修复

- 原始税区脚本在 `bcff555` 上 3 通过、2 失败。越南进口国、新加坡税区的混合索引丢失 `tax:sg:12345678`，同一条标记为 live 的固定贸易行作为缓存和本次结果分别进入两家公司，产生两条 verified Lead，各记一笔出货。
- 只移除未被身份引用的 fixture 观察时，`bcff555` 将匹配从 `same` 降为 `unknown`。以 `git archive` 导出的 `51d94c49ca89ebed077d33540e2afc0c627cdacf` 跑同一对照通过，保留原税号身份。现在原 profile 的全部引用仍在且符合原来源绑定规则时，保留该 profile 和原公司 ID。
- 新贸易行分别记录 `importerCountry` 和显式 `importerTaxCountry`，并用逐值 `importerScopedTaxId` 证据同时引用税号和它的司法区依据。生成、存储和重建使用同一个带司法区标识，沿用原 Provider、源记录 ID、来源类型、来源环境和时间。回读只使用过滤后仍保留的合格引用。税区 `SG` 与进口国 `VN` 的混合索引在 live 回读加新取得同一行时，现在只有一家公司、一条 verified Lead 和一笔出货，金额仍为 50。
- 旧混合索引缺逐值税区依据且已丢失原身份引用时，税区和税号身份匹配保持未知，即使记录中仍有进口国、裸税号和同名企业。新行未申报独立税区时沿用现有进口国回退规则，证据明确记录回退依据。无法识别的显式申报保留其原值，税区保持未知。
- 同号税号在不同司法区的两行各自保留。fixture 过滤后无法补足 live 缺失税号。两个 live 国家事实、网页组织 URI、不同 Provider 的同号组织 ID 和不同企业对照均通过。

### 固定样本保存回读

经应用 POST 建立索引，第二次 POST 在 Provider 无新增记录时复用同一公司。随后比较磁盘 JSON 和 GET 响应，执行认证审核 PATCH，再比较 GET 和磁盘。三个事实分别引用原记录 `fixture-trade-7`，原时间均为 `2025-02-09T22:14:00+07:00`，来源均为 `fixture`。审核只更新审核字段，第一次 POST 的历史记录在磁盘和回读中保持一致。以下为全量运行的实际结果摘录。

```json
{
  "runId": "3e4ef354-da4f-47ec-a3c5-66ea0cf1c45a",
  "companyId": "company_bfe73ded4e8ae1344b091a40",
  "importerTaxCountry": "SG",
  "importerCountry": "VN",
  "importerScopedTaxId": "tax:sg:12345678",
  "reusedCompanyCount": 1,
  "shipmentCount": 1,
  "reviewStatus": "rejected"
}
```

### 验证结果

| 检查 | 实际结果 |
| --- | --- |
| 原始税区审查脚本 | 修复快照 5/5 通过，原始脚本及断言保持原样。 |
| 仓库内定向验证 | `m13-tax-jurisdiction.test.mjs` 9 项通过，加入默认 `test:m13-review`。实际 HTTP 保存、回读及审核用例通过，独立 Provider 身份命名空间对照通过。 |
| 上轮原样复现包 | 6 个脚本 20/20 通过，保留 R2–R6 行为与回归。 |
| `npm ci --offline --no-audit --no-fund`、`npm test` | 从暂存树 `b76823dfe98ff779a954dc2107886537f3349a7c` 导出源码，Node.js 24.14.0、npm 11.9.0，依赖按锁文件离线安装成功。297 项通过，其中运行时 62 项。 |
| Node.js 18.0.0 | 相同快照直接运行完整套件对应的全部 36 个脚本，全部通过。 |
| `npm run test:discovery-browser` | Chrome 158.0.8127.37、Playwright 1.64.1，1440px 和 390px 各四组通过。 |

验证使用临时目录、独立索引和固定样本。真实 Provider、部署与人工业务验收仍待完成，当前停在 M1.3 等待审查。
