# Recon-AI M2.1 单企业档案服务交接

## 基线与范围

开工时重新 fetch，实际 `origin/main` 为 `9214abaa4b72956751e8ea6f50a9cc6ec37664e1`。M1.4 的 `5465e604cea2baf8500d8e41ceea3c2303086f72` 是祖先，两者的文件差异为空。新建隔离工作树并从该起点切到 `codex/recon-m2-1`。

原工作区保留在 `codex/recon-m0`，原 HEAD 为 `e086bc431dad85b33e8c61062229384d4289fdd6`。`.gitignore` 未暂存修改的 Git blob 哈希前后均为 `52135302ced5063406fea3446e8164ab777ebe3f`，`docx/` 目录的 17 个原文件前后 SHA-256 一致。任务分支只新增默认档案目录的忽略项。

## 接口与存储

| 操作 | 行为 |
| --- | --- |
| `POST /api/company-research` | 输入 `{runId, companyId, refresh?: boolean}`。成功保存或命中缓存后返回 HTTP 200 `{ok: true, dossier}`。额外业务字段不参与处理。 |
| `GET /api/company-research/:dossierId` | 返回指定版本的原档案。读取不启动采集，支持重启后回读。 |
| 错误 | 参数无效 400。运行、企业或档案找不到 404。重复企业 ID 或现代规范引用不一致 409。存储失败 500。独立 POST 限流 429。 |
| 存储 | 默认 `data/company-research/dossiers`。使用 `COMPANY_RESEARCH_DATA_DIR` 可指定其他目录。完整 JSON 先写临时文件，再用排他的硬链接原子发布。同一目录只扫描已发布的 UUID JSON 文件。 |

`src/company-research/source-company.js` 根据 run 内精确公司 ID 恢复证据，只使用企业白名单、所选企业关联 Lead 和用途限定的 HS／贸易引用。合法无 URL 贸易原文仍可由 Provider、记录 ID 和原时间追溯。HS 候选和贸易行的关税映射只进入相应产品上下文。缺少规范记录的旧扁平值作为缺口。移除其他采集环境的引用时，联系时间必须能由留存观察支持。

`dossier-model.js` 以稳定对象键排序和 SHA-256 哈希以下服务端数据。范围包括 schema、runId、companyId 与 origin。产品概念和词汇、保存的国家配置、候选税号与审核、实际保存的目标企业类型均来自 run。企业部分包括有效事实、联系、归属证据、身份、URL 线索、贸易来源与关联信息。原关联 Lead 已保存的总分、等级、评分分项、资格、人工状态、审核者、备注和时间也纳入。未保存的历史字段为 `null`。其他企业、访问时间及新生成的元数据不进入哈希。

`service.js` 和 `json-dossier-repository.js` 在同一绝对目录、runId、companyId、origin 范围串行化。排队后重读原 run 并检查缓存。普通命中返回原 ID、版本和生成时间。新档案以前一已发布版本为前序，即使输入哈希变更。刷新获得新的分配 ID、期限和用量记录。来源仍可归属的旧观察可保留原 ID 和时间，产品与国家关系按本次上下文推导。刷新失败或额度为零时，有旧资料可用就保存 `partial`，并记录本次没有新观察。HTTP 断开会停止新调用，已采集资料仍可保存。排队时被取消的请求没有新版本。并发保护适用于受控单进程。

## 采集与归属

`acquisition.js` 调用现有搜索和安全网页抓取实例，使用单阶段预算、统一页面调度和文档复用。搜索最多 3 次 Provider 尝试，页面最多 6 次 HTTP 请求，重定向逐跳计数。页面总并发为 3，同主机为 1，主动期限为 60 秒。服务端可下调。每次补查有独立分配，预算和执行记录随版本保存。定向查询以规范资料缺口为依据，包括仅有邮箱时查电话。

实际最终页面必须通过主体核验。保存的搜索命中只能由同一文档上实际出现的主体补充证明。摘要标题不足以证明产品，摘要须直接陈述本企业经营活动才支持产品事实。其他搜索命中可作为采集记录追溯。主要来源、抓取失败、限量跳过和复用均有记录。取得足够依据后结束额外页面采集。发现和研究共用提取后的文档复用函数。研究抽取保留不同大小写和不同来源的独立联系观察，并排除站点技术署名。旧发现入口沿用原抽取行为。

档案 `resultStatus` 表示资料完整性。`scopeAssessment` 记录可核对的身份、国家和产品判断，匹配理由引用证据。公司所在地、办事处、进口国及服务或出口市场分开表达。公开联系的 `observed` 表示观察到该值。采购意向、信用和资料缺口保留未知。本阶段不写原 run、不访问共享索引、不更新评分或资格，也不修改人工审核。

## 验收矩阵

| 编号 | 固定样本实际观察 |
| --- | --- |
| A1–A2 | 跨 run 公司 ID 与不存在 ID 返回 404，新增调用和文件均为零。混排证据按选定公司恢复，其他公司联系和事实没有进入。 |
| A3–A4 | 旧扁平值和缺引用保留未知，现代悬空或越出归属范围的引用、重复公司 ID 及有内容冲突的证据返回 409。无 URL 贸易记录可读，实际发现引擎输出的合法独立关税映射可恢复。把另一公司的网页填进 HS 引用会被拒绝。客户端附加的公司名、网址、产品、国家、事实、origin 和预算未覆盖服务端数据。 |
| B1–B3 | 已有 URL、仅有邮箱仍可补电话。唯一来源为有归属的联系页且没有电话时，留下已查过的缺口。多 Provider 和重定向打满 3/6 后仍按上限停止，失败与跳过分别记录。直抓和搜索命中同一文档只抓一次，两条查询的命中证据和原时间都保留。 |
| B4–B5 | 固定 DNS 迟到后未建立连接，在途连接与正文被取消。本机客户端断开后保存已有部分档案，研究阶段计 2 次页面、0 次搜索。无搜索配置的官网可补全。实际 SerpAPI 封装遇 HTTP 200 业务错误将调用记为失败，`/api/health` 更新为 `error`。 |
| C1–C3 | 普通和嵌套区块中 Beta 的邮箱、电话和 LinkedIn 未进入 Alpha，Beta 为主体时保留三类观察。不同组织 URI 和跨主体跳转未合并。普通电话未生成 WhatsApp，明确的 wa.me 进入观察。脚本、样式、税号、订单号和技术署名未生成联系。 |
| C4–C5 | 同 URL 的多邮箱、多电话、大小写变化和重复观察保留不同 ID 与原时间。过滤 fixture 后只使用 live 支持时间。中国总部服务越南、越南办事处经营其他商品、越南经营目标商品三个固定样本分别给出范围判断。第三方摘要中的 Beta 产品没有进入 Alpha 的匹配依据。 |
| D1–D3 | 真实 POST、显式刷新及 GET 后原 run 和索引文件字节一致。普通复用和 GET 在重启前后不触发外部调用。同公司不同 run 的产品和国家单独评估，review 快照及 origin 进入缓存约束。 |
| D4–D6 | 同目录两 Repository 的并发普通请求创建一份。并发刷新产生递增版本和不同分配 ID，旧 JSON 字节一致。完整档案刷新实际重访关键来源。失败和零预算分别留下新阶段记录、旧观察与 partial，排队取消不建档。 |
| E1–E3 | 用例分别得到 empty、unavailable、partial、complete。实际本机写入阶段触发文件系统发布失败，HTTP 返回 500，历史文件与版本号没有变化，下一次成功使用下一个版本号。研究开始后的认证审核保留在原 run，历史档案继续展示其原拒绝状态及备注。 |

## 实际本机 HTTP 摘录

同一 Viet Sink 固定样本经过真实服务入口、独立目录、原始 HTTP 回读与重启。首次研究从产品页和联系页取得观察，显式刷新重访一个页面。以下为最终全量套件保存的首次档案节选，电话与证据使用相同观察时间。

```json
{
  "dossier": {
    "id": "d87eddd9-c6a2-4c30-912b-3c915c0e258c",
    "version": 1,
    "runId": "7d673e29-d126-4d7c-a7bd-c0dff960ee12",
    "companyId": "company_f4f5851cfa6765759a8bd9b0",
    "evidenceOrigin": "fixture",
    "resultStatus": "complete",
    "contacts": [
      {
        "id": "contact_24962477-bf82-4820-a0a7-74eca0d89e28",
        "type": "phone",
        "value": "+842812345678",
        "evidenceIds": [
          "ev_22ff1c5f-3c3e-4086-8908-2eacb773bc67"
        ],
        "status": "observed",
        "observedAt": "2026-12-02T16:46:42.335Z"
      }
    ],
    "evidenceRecords": [
      {
        "id": "ev_22ff1c5f-3c3e-4086-8908-2eacb773bc67",
        "sourceUrl": "https://www.vietsink.vn/contact",
        "excerpt": "Viet Sink Import Export Co., Ltd contact · tel:+842812345678",
        "retrievedAt": "2026-12-02T16:46:42.335Z",
        "origin": "fixture"
      }
    ],
    "budgetUsage": {
      "allocationId": "1d712e6d-bb42-493a-9fc8-e610365dafb9",
      "used": {
        "search": 0,
        "page": 2
      }
    }
  },
  "checks": {
    "leadReviewStatus": "rejected",
    "diskMatchesGet": true,
    "restartMatchesGet": true,
    "unchangedRunAndIndex": true
  }
}
```

## 验证记录

| 命令 | 环境与结果 |
| --- | --- |
| `npm ci --offline --no-audit --no-fund` | Node.js 24.14.0、npm 11.9.0，退出 0，按原锁文件安装。 |
| 基线 `npm test` | 同一运行时，退出 0，计数输出 321 项通过。 |
| `npm run test:company-research`、`node test/runtime/company-research.test.mjs` | 纳入最终完整回归。研究用例 27 项，实际回环 HTTP 用例 4 项。 |
| `npm test` | Node.js 24.14.0、npm 11.9.0，退出 0，计数输出 352 项通过。 |
| Node.js 18.0.0 | 按 `package.json` 展开 `npm test`，直接逐项执行全部 46 个 Node 入口，均退出 0。计数输出 350 项通过。该版本输出 Fetch 及测试运行器实验性提示。 |
| `npm run test:discovery-browser` | 实际 Chromium 156.0.8078.4、Playwright Core 1.64.1，退出 0。1440px 七组、390px 五组、1560px 一组。 |
| M1 同样本对照 | `node compare.mjs <基线 git archive 快照> <本轮工作树>`，临时比较脚本退出 0。 |
| 语法与差异 | 修改的 JS/MJS 逐个执行 `node --check`。工作树与暂存区差异分别执行 `git diff --check`、`git diff --cached --check`。 |

相同发现样本在基线源码快照和最终工作树通过实际回环 HTTP。两边均得到四个相同企业 ID，评分依次为 45、48、42、43，资格依次为 verified、probable、probable、probable。实际 1 次搜索、1 次页面请求、63 条查询执行记录及 33 条规范证据的内容和关联一致。比较时按证据值对应独立运行生成的 ID 和采集时间。每次运行内，认证拒绝前后及 GET 与磁盘的原 Lead ID、证据 ID 和时间逐值一致，固定贸易源的原始时间也跨两版比较。

## 交接边界

结果停在 M2.1 任务分支等待审查。M2.2 界面、M2.3 批量、真实 Provider 调用、人工业务验收、联系可达性核查与部署待后续。固定样本运行采用临时目录、独立索引和受控传输。任务分支的本地和远端完整 SHA 见本轮交付回复。 [GitHub 差异](https://github.com/MCpaiqi/Recon-AI/compare/9214abaa4b72956751e8ea6f50a9cc6ec37664e1...codex/recon-m2-1)

## M2.1 R1/R2 补修复验

补修日期为 2026-12-03（香港时间）。本地和实际远端 `codex/recon-m2-1` 均从审查基线 `d36c5d904872ea5ee2d06b9e1800623cf156c0ca` 起步。任务工作树和暂存区起始干净。审查报告与原 ZIP 只读，ZIP 的 SHA-256 为 `30e1f6fd99573e38e30bf8a782bb59a6fad4fb6a4876fb3e6c8e0d6e76e79c20`。

### R1 失败刷新继承旧观察

基线的普通身份匹配无法识别原 run 中只有搜索摘要的企业，即使前一档案已在相同文档中确认了实际主体。原包基线用例中，版本 1 为 `complete`，有两条联系，身份为 `supported`。全部新采集失败后，版本 2 为 `partial`，联系降为零，身份变为 `unknown`，后续缓存与按新 ID 回读显示相同缺失。

补修后，先核对版本所属的 run、company 和 origin。对于普通匹配仍未知且原 run 没有已确认名称的情况，核对当前引用的搜索证据与前一档案中的该记录逐值一致，再用同一文档上的已接受网页身份记录确认主体。保留的事实和联系沿用原 ID、引用和时间，产品与国家关系按当前上下文重算。失败刷新获得新版本及独立分配，结果仍为 `partial`，同时报告 `PRIOR_OBSERVATIONS_RETAINED` 和 `REFRESH_NO_NEW_OBSERVATION`。原包正向对照中，已有强身份的公司继续保留两条联系。跨文档跳转、同名不同组织、税区和 fixture/live 对照继续通过。

### R2 技术署名的联系归属

| 原包场景 | 基线实测 | 补修后实测 |
| --- | --- | --- |
| 同一 div 的行内 span 署名 | 0 条联系，`partial`，2 次搜索、3 次页面 | 保留业务邮箱和电话，`complete`，0 次搜索、1 次页面 |
| 明确的 `Website designed and developed by` | 3 条联系，技术商邮箱为 `observed` | 只保留业务邮箱和电话，`complete` |
| 独立嵌套 div 署名对照 | 业务邮箱和电话保留 | 同样保留两条，引用及固定观察时间一致 |
| Beta 为主体的对照 | 邮箱、电话、LinkedIn 保留 | 三条均为 Beta 的 `observed` 联系 |

研究抽取根据链接相邻说明或其所在小区块识别技术署名，业务联系仍使用既有主体上下文。额外覆盖了行内普通经销商标注，防止技术署名处理丢失 Beta 对其链接的归属。已有多渠道、大小写独立观察、逐值引用和原观察时间的回归继续通过。

### 本机 HTTP 与持久化

实际运行 `POST /api/lead-discovery` 生成仅有摘要身份的 run。研究首次 POST 确认同一页并保存两条联系，显式刷新让网页和搜索均返回 HTTP 503。刷新版本保留事实、联系、身份、整个证据数组和时间。旧档案、源 run 和共享索引前后字节相等。普通 POST 缓存命中和新旧 ID 的 GET 在重启前后返回相同档案，固定传输无新增调用。以下为最终全量测试摘录。

```json
{
  "fixture": "M21_R1_HTTP",
  "runId": "5b041762-e479-4e4b-9294-d402b3f7d18f",
  "companyId": "company_b822a386701bcdd5133fd7b6",
  "previousDossierId": "1d04963d-b223-4750-9cd1-9257eeff0d13",
  "dossierId": "49a38479-0a1b-4c0c-918c-d2e94f91ff69",
  "resultStatuses": [
    "complete",
    "partial"
  ],
  "used": [
    {
      "search": 0,
      "page": 1
    },
    {
      "search": 1,
      "page": 4
    }
  ],
  "allocations": [
    "088805e6-104e-4d1b-8a58-207394644a61",
    "226e63d6-313e-4f80-82be-eda4cbd195bb"
  ],
  "contacts": [
    {
      "id": "contact_436dd51a-8444-4907-916b-929d95fe4aae",
      "type": "email",
      "observedAt": "2026-12-03T04:15:10.550Z",
      "evidenceIds": [
        "ev_e703f0e7-3d04-4f54-8c66-7d2ad090f2c6"
      ]
    },
    {
      "id": "contact_7f53b74c-2ee1-422f-b1eb-45e8a3040b03",
      "type": "phone",
      "observedAt": "2026-12-03T04:15:10.550Z",
      "evidenceIds": [
        "ev_d3f6c06e-6f57-447c-99cd-478d477abad3"
      ]
    }
  ],
  "retainedEvidenceCount": 15,
  "diskMatchesPost": true,
  "restartMatchesGet": true,
  "runAndIndexUnchanged": true
}
```

### 实际验证

| 命令 | 运行环境与实际结果 |
| --- | --- |
| `npm ci --offline --no-audit --no-fund` | 审查基线的临时 `git archive` 快照，Node.js 24.14.0、npm 11.9.0，退出 0，沿用锁文件。 |
| `node run-review.mjs <基线快照绝对路径>` | 原 ZIP 中的 runner 与测试未改动。基线 3 通过、3 失败，退出 1。 |
| `node run-review.mjs <补修工作树绝对路径>` | 同一原 ZIP 的 6 项全部通过，退出 0。 |
| `npm run test:company-research` | 34 项通过，含原包六项和行内经销商归属回归，退出 0。 |
| `npm test` | Node.js 24.14.0、npm 11.9.0，计数输出 360 项通过，含 5 项企业研究本机 HTTP 回归，退出 0。 |
| Node.js 18.0.0 | 按 `package.json` 直接运行全部 48 个 Node 测试入口，计数输出 358 项通过，全部退出 0。 |
| `npm run test:discovery-browser` | Chromium 156.0.8078.4、Playwright Core 1.64.1，1440px 七组、390px 五组、1560px 一组，退出 0。 |
| 语法与差异 | 本轮修改的 JS/MJS 逐个执行 `node --check`，工作树和暂存区分别执行 `git diff --check` 与 `git diff --cached --check`，均退出 0。 |

### 交接与工作区

生产改动位于 `src/company-research/acquisition.js`、`src/lead-discovery/company/company-extractor.js`、`src/lead-discovery/company/contact-extractor.js`。默认入口更新于 `package.json`，原包六项断言分别纳入 `test/company-research/review-retention.test.mjs` 与 `test/company-research/review-contact-credits.test.mjs`。`test/company-research/contact-provenance.test.mjs` 增加行内归属对照。实际 HTTP 验证在 `test/runtime/company-research.test.mjs` 及其固定样本工具 `test/runtime/fixture-server.mjs`、`test/runtime/provider-fixture.mjs`。

原工作区保留在 `codex/recon-m0`，HEAD 仍为 `e086bc431dad85b33e8c61062229384d4289fdd6`，未暂存 `.gitignore` 哈希仍为 `52135302ced5063406fea3446e8164ab777ebe3f`。开工清单中的 18 个顶层 `docx/` 文件 SHA-256 前后一致。随后提供的 ZIP 及目录递归清单也逐一核对保留。

停在 M2.1 补修等待审查。真实 Provider、人工业务与可达性核查、M2.2 界面、M2.3 批量、合并及部署仍待后续。 [本轮差异](https://github.com/MCpaiqi/Recon-AI/compare/d36c5d904872ea5ee2d06b9e1800623cf156c0ca...codex/recon-m2-1)

## M2.1 c7e0458 增量补修复验

2026-12-03（香港时间）。开工 fetch 后，本地与实际远端任务分支均为 `c7e04582826d7b74c9c9621294b5e5bd5dd02951`，`main` 为 `9214abaa4b72956751e8ea6f50a9cc6ec37664e1`。任务工作树和暂存区干净。新复现 ZIP 的 SHA-256 为 `36ba8064b1c066b3415a962bf02b542cbadf7979fc2b566925cdbf1032625ef3`，上轮原 ZIP 的 SHA-256 为 `30e1f6fd99573e38e30bf8a782bb59a6fad4fb6a4876fb3e6c8e0d6e76e79c20`。

### 三项复验

| 场景 | 审查基线 | 补修后 |
| --- | --- | --- |
| R1-A 同文档名称仅大小写不同 | 首次 `partial / supported / 2 条联系`，失败刷新退化为 `partial / unknown / 0 条联系`，随后缓存也读到 0 条。 | 首次和失败刷新均为 `partial / supported / 2 条联系`。新版本保留两种名称原文、逐值事实、联系 ID、证据引用与观察时间。后续缓存与按新 ID 回读一致。 |
| R2-A 署名文字在独立 `span` 中，技术商链接紧邻 | Alpha 档案为 `complete`，包含业务邮箱、电话及技术商邮箱。 | 保留 Alpha 业务邮箱和电话，档案仍为 `complete`。紧邻链接标记为技术署名，技术商邮箱未进入规范联系。 |
| R2-B 外层 Beta 说明，链接包在 `span` 中 | Alpha 错收 Beta 的邮箱、电话和 LinkedIn，档案为 `complete`。 | 外层归属仍约束三条链接。Alpha 档案为 `partial`、0 条联系。Beta 为实际页面主体时同一联系区仍得到三条 `observed` 联系，原固定观察时间不变。 |

R1-A 继续使用相同 run、company、origin 和逐值相同的当前摘要证据。先前档案的身份仍须受支持。参与同文档复核的网页名称必须有该文档的规范身份记录支持，并在规范化后得到一个一致的名称，且与当前摘要名、已确认身份一致。两条原文的 `conflicting` 状态继续保留，范围结论按本次上下文重算。同名其他组织、跨文档、税区和 fixture/live 的现有边界回归通过。

R2-A 保留同一区块内与链接相邻的署名文字，纯文本的 `span` 或 `small` 不会截断它。该标签只传到相邻链接或明确的技术署名区块。R2-B 在行内包装链上回溯到最近的联系区块，并沿用该区块的企业说明。未跨越独立区块扩散署名或归属。等价结构对照覆盖无包装、单层和嵌套 `span`／`small`、两侧正常业务链接及独立区块。

### 本机 HTTP 与持久化

以原生 HTTP 创建仅有摘要身份的发现 run，先用同一网页的全大写标题和结构化组织名称确认主体，再让刷新阶段的每次网页与搜索请求均返回 HTTP 503。普通 POST 缓存复用及新旧 ID 的 GET 在真正重启进程前后均按原样返回，无额外采集。旧档案、原 run 和共享索引的字节对照一致。将最终测试工具放入 `c7e0458` 临时快照时，大小写用例在联系保留断言失败。最终运行的摘录如下。

```json
{
  "fixture": "M21_R1_HTTP",
  "scenario": "letter-case variant",
  "firstNames": [
    {
      "field": "companyName",
      "value": "Viet Sink Import Export Co., Ltd",
      "status": "conflicting",
      "evidenceIds": [
        "ev_a13e34d7-a8fa-4225-a88e-92f82e74bfb5"
      ],
      "verifiedAt": null
    },
    {
      "field": "companyName",
      "value": "VIET SINK IMPORT EXPORT CO., LTD",
      "status": "conflicting",
      "evidenceIds": [
        "ev_df927861-7cfb-4436-b9ab-185b28e3eac9"
      ],
      "verifiedAt": null
    }
  ],
  "runId": "2cf5a24e-5fff-43f6-bcb3-fc65c2bd86b1",
  "companyId": "company_b822a386701bcdd5133fd7b6",
  "previousDossierId": "344cb224-1579-4b04-bed2-979cdb98a5cb",
  "dossierId": "9a9b51c7-42bc-4a12-a9dc-dede2a73df6f",
  "resultStatuses": [
    "partial",
    "partial"
  ],
  "used": [
    {
      "search": 2,
      "page": 2
    },
    {
      "search": 2,
      "page": 4
    }
  ],
  "allocations": [
    "182ea58d-71dc-4e3b-8c84-5a5847270edd",
    "f5dbeee6-49ac-456c-bac1-20c1ae55b37e"
  ],
  "contacts": [
    {
      "id": "contact_cf69c213-6af7-409a-b6c3-4c3ba95f7656",
      "type": "email",
      "observedAt": "2026-12-03T04:37:33.944Z",
      "evidenceIds": [
        "ev_4cbbdb15-2b81-43ca-b88a-e5abf8b3f202"
      ]
    },
    {
      "id": "contact_5792c23d-8281-4aa7-b9c9-eb62b617076a",
      "type": "phone",
      "observedAt": "2026-12-03T04:37:33.944Z",
      "evidenceIds": [
        "ev_2eef3fdc-055f-46e8-b51b-e340c1aee4fd"
      ]
    }
  ],
  "retainedEvidenceCount": 15,
  "diskMatchesPost": true,
  "restartMatchesGet": true,
  "runAndIndexUnchanged": true
}
```

### 实际验证

| 命令 | 运行环境与实测结果 |
| --- | --- |
| `node run-review.mjs <c7e0458 临时快照>` | 新原包 2 通过、3 失败，退出 1。追加 `d36c5d9` 快照后，三个旧版 R2 对照均通过，合计 5 通过、3 失败。 |
| `node run-review.mjs <补修工作树>` | 新原包 5/5 通过，退出 0。追加旧版快照对照后 8/8 通过。 |
| 上轮原 ZIP 的 `node run-review.mjs <补修工作树>` | 原文件与断言原样执行，6/6 通过，退出 0。该包在本轮开工的审查基线也为 6/6。 |
| `node --test --test-name-pattern="R1 loopback" test/runtime/company-research.test.mjs` | 本机 HTTP 相同拼写及大小写变体均通过，退出 0。大小写变体在覆入同一固定样本工具的 `c7e0458` 临时快照中退出 1，失败在两条旧联系的保留断言。快照依赖由 `npm ci --offline --no-audit --no-fund` 安装，退出 0。 |
| `npm test` | Node.js 24.14.0、npm 11.9.0，计数输出 365 项通过，含 38 项研究回归和 6 项企业研究本机 HTTP 用例，退出 0。 |
| Node.js 18.0.0 | 按 `package.json` 展开并逐个执行完整回归的 48 个 Node 入口，计数输出 363 项通过，全部退出 0。 |
| `npm run test:discovery-browser` | 实际 Chromium 156.0.8078.4、Playwright Core 1.64.1，1440px 七组、390px 五组、1560px 一组，退出 0。 |
| 语法与差异 | 所有修改的 JS/MJS 逐个执行 `node --check`，工作树和暂存区执行 `git diff --check` 与 `git diff --cached --check`，均退出 0。 |

生产改动位于 `src/company-research/acquisition.js` 和 `src/lead-discovery/company/contact-extractor.js`。本轮反例和正向对照加入现有 `test/company-research/review-retention.test.mjs`、`test/company-research/review-contact-credits.test.mjs` 入口。新增大小写 HTTP 用例沿用 `test/runtime/company-research.test.mjs` 和既有固定样本工具，以上均由 `npm test` 执行。

原工作区仍为 `codex/recon-m0`，HEAD `e086bc431dad85b33e8c61062229384d4289fdd6`。原 `.gitignore` 未暂存修改的哈希 `52135302ced5063406fea3446e8164ab777ebe3f` 与开工时一致。开工记录的 `docx/` 递归清单共 29 个文件，含两个原 ZIP，结束时逐个核对 SHA-256。

停在 M2.1 补修审查。真实 Provider 仍待调用授权，人工业务核查、合并、部署及 M2.2 留待后续。 [本轮差异](https://github.com/MCpaiqi/Recon-AI/compare/c7e04582826d7b74c9c9621294b5e5bd5dd02951...codex/recon-m2-1)

## M2.1 c615f4a 技术署名区收尾

本轮依据 `Recon_AI_M2_1_c615f4a_review.md` 第 6 节，在隔离工作树的 `codex/recon-m2-1` 上执行。开工时本地和实际远端任务引用均为 `c615f4a13310d2bbacd6ea57d3f59ad0a8e99241`。复现包 `Recon_AI_M2_1_c615f4a_review_cases.zip` 的 SHA-256 为 `F3DFDEC815866C8343100B21AB4C4203322A720450FD49351C8F2F9CA23AAE0B`。

### 根因与修复

提取器此前在进入链接时才检查当前行内区域开头的技术署名。链接先经过一层 `span` 或 `small` 时，署名传入包装层成了相邻文字，第一条链接消耗了这段上下文，后续同区链接便失去技术商归属。现在进入链接或行内包装前，先用当前区域自己的开头文字确认技术署名，区内子节点继承该标记。来自区外的相邻标签仍只约束紧邻链接，后续业务联系继续按其自身证据收录。

| 本次反例 | 基线档案中的规范联系 | 修复后档案中的规范联系 |
| --- | --- | --- |
| `credit-region-nested-link-group`，多条链接整体包装 | Alpha 的 `sales@alphasupplies.example`、`+84281234567`，以及误收的技术商电话 `+442079460123` | Alpha 的 `sales@alphasupplies.example`、`+84281234567` |
| `credit-region-individual-link-wrappers`，多条链接逐条包装 | Alpha 的 `sales@alphasupplies.example`、`+84281234567`，以及误收的技术商电话 `+442079460123` | Alpha 的 `sales@alphasupplies.example`、`+84281234567` |

两例的技术商邮箱和电话标记均从 `[true, false]` 变为 `[true, true]`，顺序为邮箱、电话。Alpha 两条联系继续为 `observed`，各自保留来源摘录和固定时间 `2026-12-03T06:00:00Z`。两个档案均为 `complete`，各消耗 1 次网页、0 次搜索。六项原有对照继续通过，覆盖直接多链接署名区、署名文字单独包装、区外相邻标签后独立的业务联系、Alpha 排除 Beta 联系、Beta 为真实主体时收录邮箱/电话/LinkedIn，以及相邻的 Alpha/Beta 独立区块。

### 实际验证

| 检查 | 运行环境与实测结果 |
| --- | --- |
| 本轮原 ZIP 的 `node run-review.mjs <审查基线或补修工作树>` | Node.js 24.14.0，改动前 6 通过、2 失败，退出 1。改动后 8/8，退出 0。 |
| 两轮旧原 ZIP 的 `node run-review.mjs <补修工作树>` | `c7e0458` 审查包 5/5，含 `d36c5d9` 旧版快照对照时共 8/8。初版审查包 6/6。均退出 0，原包断言原样运行。 |
| 默认回归入口 | `test/company-research/review-contact-credits.test.mjs` 新增 4 项，覆盖直接链接、整体包装、标签包装和逐条包装，每项检查区前和区后的 Alpha 业务联系。两项包装反例在生产修复前失败。企业研究归属、联系证据及发现企业归属定向测试共 37 项通过，退出 0。 |
| `npm test` | Node.js 24.14.0、npm 11.9.0，共 369 项通过，含 42 项企业研究用例和 6 项本机 HTTP 企业研究用例，退出 0。R1-A 大小写同文档失败刷新及真实进程重启继续通过。 |
| Node.js 18.0.0 | 逐个执行 `package.json` 完整回归的 48 个 Node 入口，共 367 项通过，各入口均退出 0。 |
| `npm run test:discovery-browser` | 实际 Chromium 156.0.8078.4、Playwright Core 1.64.1。1440px 七组、390px 五组、1560px 一组，共 13 组通过，退出 0。 |
| 语法与差异 | 对本轮两处 JS/MJS 执行 `node --check`，执行 `git diff --check` 和 `git diff --cached --check`，均退出 0。 |

原工作区保留在 `codex/recon-m0` 的 `e086bc431dad85b33e8c61062229384d4289fdd6`。原 `.gitignore` 的未暂存修改仍在，内容哈希与开工一致。`docx/` 的 31 个文件（含三轮 ZIP）逐个核对 SHA-256，均与开工记录一致。

停在 M2.1 审查。真实 Provider 调用仍待授权，人工业务与联系可达性核查留待后续。 [本轮差异](https://github.com/MCpaiqi/Recon-AI/compare/c615f4a13310d2bbacd6ea57d3f59ad0a8e99241...codex/recon-m2-1)
