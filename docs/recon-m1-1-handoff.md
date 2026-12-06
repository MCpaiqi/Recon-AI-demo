# Recon-AI M1.1 证据与前后端契约

## 基线与范围

本轮起始 HEAD 为 `e086bc431dad85b33e8c61062229384d4289fdd6`。在干净的隔离工作树创建了 `codex/recon-m1-1`。原工作区仍在 `codex/recon-m0`，其中已有的 `.gitignore` 修改及 `docx/` 文件保留。没有找到含项目指令的 `AGENTS.md`。

## 记录与引用

| 路径 | 含义 |
| --- | --- |
| `run.evidenceRecords[]` | 规范证据，包含 ID、URL、来源类型、标题、最多 320 字的片段、采集／发布／事件时间、origin、Provider 和可用的源记录 ID。 |
| `company.evidenceRecordIds[]`、`lead.evidenceRecordIds[]` | 企业及相应 Lead 的证据引用。企业级保留参与该候选的来源，单项事实和渠道只引用支持其值的来源。 |
| `company.facts[]`、`company.contacts[]` | FactRecord 保留值、状态、证据 ID、已知核验时间。ContactRecord 保留业务 ID、类型、值、状态、证据 ID、已知观察时间。 |
| `run.evidenceLinks.hs[]`、`run.evidenceLinks.trade[]` | `{legacyId, evidenceRecordId, origin}`。原 HS／贸易证据和引用继续使用原 ID。可适配记录获得有命名空间的规范 ID。未知来源保留旧记录，映射的 `evidenceRecordId` 和 `origin` 为 `null`。不合法的贸易来源时间会在链接的 `dateIssues` 中注明。 |
| `run.hsCodes[].evidenceRecordIds` | 候选的规范证据引用。HS 审核在同一次 JSON 保存中追加旧 manual evidence 及其 `user` 规范记录，并保留旧候选与解析器引用。 |

原有 `lead.evidence` 仍为评分输入，`company.evidenceIds` 和 `lead.tradeData.evidenceIds` 仍关联原 Trade evidence。`run.id`、`company.id`、`lead.id`、`lead.companyId` 以及 `{ok, run}` API 封装按原约定使用。

## 采集、保存和展示

- 搜索阶段按实际命中记录 URL、标题、摘要和返回时间，再沿用原域名聚合。相同域名的其他摘要保有自己的 URL 和文本。抓取成功记录最终 URL 和实际原文片段。抓取失败仍保留搜索摘要。跳转到另一家企业页面时，原摘要保留自身归属，不能用来支持跳转后的企业事实。
- 企业字段依据实际来源建立引用。产品字段表示来源中实际提及的产品。目标国、搜索词和旧所在地匹配信号不会补成企业所在地。缺乏明确地点依据时，规范事实及页面所在地为未知。
- 联系渠道按类型保存并引用自己的来源。原文明确标注的电话和可归属到贸易源记录的有效类型值可标为 `observed`，仍需核验归属和可达性。缺少逐值来源的旧值为 `unverified`。普通电话保留为 `phone`，详情链接使用 `tel:`。贸易所在地取明确的源记录字段，CSV 配置的默认国家不构成所在地依据。
- 生产采集的 origin 由服务器可信上下文提供。固定样本由测试进程标记为 `fixture`，审核和用户分类输入为 `user`。模型推断和模型给出的 URL 无外部取证含义。种子和 mock 记录不升级为 `live`。
- JSON 保存、现有 GET／PATCH、企业索引和前端投影沿用已有 ID 与原始时间。缓存复用的贸易企业继承仍可解析的旧贸易记录及适配链接。旧索引访问时间仍用于旧评分逻辑，规范记录的 `retrievedAt`、`eventAt`、`verifiedAt` 与其独立。贸易行或 Provider 元数据的原时区与精度保留，仅有日期时不填时分秒。
- 页面表单成功路径使用 `toDiscoveryView(run)`，保留业务 ID、审核状态、来源、评分分项和完整联系数组。独立 HS 候选在无主关键词时仍可展示。详情由已取得的 run 渲染，链接经过协议和类型检查，正文继续转义。

## API 固定样本

以下为浏览器行为检查中的真实固定样本，省略无关外层字段和证据字段。`/contact` 只有独立摘要。企业名及邮箱分别指向支持各自值的原文片段。发布时间、事件时间和人工核验时间保持未知。

```json
{
  "fixture": true,
  "fact": {
    "field": "companyName",
    "value": "Viet Sink Import Export Co., Ltd",
    "status": "supported",
    "evidenceIds": [
      "ev_c4a58aa1-bf33-41a9-b871-f483eaf3cb7a"
    ],
    "verifiedAt": null
  },
  "contact": {
    "id": "contact_2f279e9b-c650-46ad-832c-cc609b746e27",
    "type": "email",
    "value": "sales@vietsink.vn",
    "evidenceIds": [
      "ev_fe653d23-e767-45f3-a70b-d406340d8d26"
    ],
    "status": "observed",
    "observedAt": "2026-12-02T02:09:31.453Z"
  },
  "evidenceRecords": [
    {
      "id": "ev_7f366985-cf93-432f-9c7a-913f59cd337b",
      "sourceType": "search_snippet",
      "sourceUrl": "https://www.vietsink.vn/contact",
      "excerpt": "Contact desk handles dealer enquiries.",
      "retrievedAt": "2026-12-02T02:09:31.442Z",
      "publishedAt": null,
      "eventAt": null,
      "origin": "fixture"
    },
    {
      "id": "ev_c4a58aa1-bf33-41a9-b871-f483eaf3cb7a",
      "sourceType": "company_website",
      "sourceUrl": "https://www.vietsink.vn/products/kitchen-sinks",
      "excerpt": "Viet Sink Import Export Co., Ltd Viet Sink Import Export Co., Ltd Nhà nhập khẩu và nhà",
      "retrievedAt": "2026-12-02T02:09:31.453Z",
      "publishedAt": null,
      "eventAt": null,
      "origin": "fixture"
    },
    {
      "id": "ev_fe653d23-e767-45f3-a70b-d406340d8d26",
      "sourceType": "company_website",
      "sourceUrl": "https://www.vietsink.vn/products/kitchen-sinks",
      "excerpt": "mailto:sales@vietsink.vn",
      "retrievedAt": "2026-12-02T02:09:31.453Z",
      "publishedAt": null,
      "eventAt": null,
      "origin": "fixture"
    }
  ]
}
```

## 验证

| 命令 | 实际结果 |
| --- | --- |
| M0 基线干净快照 `npm ci --offline --no-audit --no-fund`、`npm test` | Node.js 24.14.0、npm 11.9.0，均退出 0。21 个 Lead Discovery 单元脚本、5 个既有集成或回归入口、42 个运行时场景通过。 |
| `node test/evidence/evidence-record.test.mjs`、`node test/frontend/discovery-model.test.mjs` | 实现前均退出 1，因模块尚不存在。实现后分别有 4 项、3 项通过。 |
| `node test/lead-discovery/search-acquisition.test.mjs`、`node test/lead-discovery/discovery-pipeline.test.mjs`、`node test/lead-discovery/json-repository.test.mjs` | 新断言在接入前退出 1，分别暴露命中、run 和审核引用字段缺失。接入后均退出 0。 |
| `node --test --test-name-pattern='M1.1 evidence\|a later trade page failure' test/runtime/capability-state.test.mjs` | 两项通过，覆盖实际 POST、文件、GET、认证审核、缓存、逐企业引用和旧贸易 ID。贸易采集时间的时区精度用例先失败，修复后通过。 |
| `npm run test:keywords`、`npm run test:prospect` | 均退出 0。 |
| 独立复核修复前后的定向验证 | `discovery-pipeline`、`trade-evidence` 和缓存的针对性用例在修复前均退出 1。修复后，相关发现、贸易、去重和索引测试均退出 0，API 定向检查 3 项通过。 |
| M1.1 干净源码快照 `npm ci --offline --no-audit --no-fund`、`npm test` | Node.js 24.14.0、npm 11.9.0，均退出 0。21 个单元脚本、5 个既有集成或回归入口、4 个证据用例、3 个投影用例和 44 个运行时用例通过。44 个用例含 M0 原有 42 项。 |
| Node.js 18.0.0 直接执行证据、投影和运行时脚本 | 首轮新增审核用例因该版本 Fetch 屏蔽 `Set-Cookie` 退出 1。固定样本注册改用原始本机 HTTP 响应头后，三组均退出 0，分别 4、3、44 项通过。 |
| 以同一固定样本比较 M0 和 M1.1 | 临时 `node compare.mjs <M0 快照>` 退出 0。把相同的样本 Provider 接到两份代码，双方均得到 4 家企业，分数和资格分别为 55／verified、75／verified、71／verified、65／probable。企业 ID、Lead 关联、评分分项、旧 `completed`、`partial`、`local`、HS／Trade 引用和 `{ok, run}` 封装一致。 |
| `npm run test:discovery-browser` | 退出 0。1440px 和 390px Chromium 共验证两次。每次使用实际 POST 和审核 PATCH／GET，在浏览器收到的固定样本中控制 0／缺失分数及无主关键词条件。详情打开后没有 `/api/prospect-details` 请求，也没有页面脚本错误。 |

浏览器复跑可使用已有的 Playwright 和 Chromium。设置 `RECON_PLAYWRIGHT_MODULE` 为可加载的 Playwright 或 Playwright Core 模块文件，必要时设置 `RECON_CHROMIUM_PATH` 为已安装 Chromium 的可执行文件，再运行 `npm run test:discovery-browser`。固定样本服务器使用临时数据目录，浏览器拦截本机回环之外的请求。

## 验收边界与下一任务

| 验收层级 | 状态 |
| --- | --- |
| 代码实现 | 共享记录、采集、企业与 Lead 关联、合并、JSON 保存、现有 API 及页面已接通。 |
| 固定样本验证 | 通过。覆盖同域不同摘要、两家企业逐值联系证据、旧 ID、原时间、缓存、拒绝状态和评分兼容。 |
| 真实联网 | 未执行，使用隔离模型、搜索、贸易及网页固定样本，没有使用用户的 Provider 额度。 |
| 部署和人工业务验收 | 未执行。企业身份、产品范围、真实来源与联系可达性仍待人工核查。 |

下一独立任务为 M1.2。当前同域 `/products` 与 `/contact` 保有不同摘要，仍按现有域名策略安排页面抓取。跨页面企业身份、所在地、商品归属与错误合并留待 M1.2。旧索引的召回与评分时效保留原策略，属于 M1.3。

## M1.1 收尾复核

本轮从 `codex/recon-m1-1` 的 `ff7413b7ad74faff786013496df36eb909ad6d82` 开始，隔离工作树起始干净。原工作区的 `.gitignore` 修改与 `docx/` 文件已保留。

| 项目 | 复现与原因 | 修复与定向验证 |
| --- | --- | --- |
| A 联系主体 | Alpha 页面的主身份被沿用到每个链接，Beta 的邮箱、电话和 LinkedIn 都成了 Alpha 的 `observed`，片段只剩链接。嵌套标题和独立标签也曾丢失归属。 | 联系值结合所在区块、标签和标题建立归属。Beta 的三项值从 Alpha 的规范记录中排除，旧字段作为 `unverified` 可兼容展示。Beta 为页面主体时三项仍为 `observed`。明确标注主体的普通 `div` 电话保留来源，独立区块中归属不明的电话为 `unverified`。 |
| B 地址主体 | 第一条 `PostalAddress` 被直接用来支持 Alpha 的国家、城市和地址，即使其所属组织是 Beta。复用完整地址片段时，长街道还会把国家和城市截断。 | 依据结构化地址与匹配组织的关系生成所在地事实。Beta 地址留在 Beta 时 Alpha 的三个字段均为 `unknown`，地址移给 Alpha 则三项均有来源。逐字段片段覆盖 `Country.alternateName` 和长街道样本。带主体的可见地址仍可支持其中明确出现的城市。 |
| C 贸易产品 | 适配器只读 `productDescription`，只含产品数组的行经过保存后只有 `productMention=null`。行的来源标签也可能与实际 Provider 不同。 | 合并 `productDescription` 和现有正规化数组中的实际值，使用该行的 Provider、源记录 ID、来源和原始时间建立产品引用。JSON 往返覆盖 `products`、`productKeywords`、描述与数组重合，以及无产品控制组。 |
| D 联系投影 | 投影用小写邮箱键存规范记录，最后一项覆盖之前的 ID、时间与证据。 | 规范记录按自身 ID 保留。类型和值只用于避免重复补入旧字段。实际 Provider、发现、JSON 保存、读取和投影后，两条大小写相近的邮箱各自保持 ID、证据和 `observedAt`。 |
| E 详情来源 | 同 URL、类型、来源和片段的两个贸易观察在详情只显示第一条。 | 详情按证据 ID 消除重复引用，显示两条来源的记录 ID、原始采集及事件时间。Chromium 对两种视口均检查两条贸易观察，并额外加入一个重复证据 ID，详情仍显示两条。 |

### 验证结果

| 命令或检查 | 实际结果 |
| --- | --- |
| 修复前运行新反例 | `node test/lead-discovery/company-provenance.test.mjs`、`node test/lead-discovery/trade-evidence.test.mjs`、`node test/frontend/discovery-model.test.mjs` 和 `npm run test:discovery-browser` 各退出 1。A/B 首批 5 项失败，C 的三组产品输入失败，D 丢失一条规范邮箱记录，E 实际详情只显示 1 条来源。复核新增的归属、截断和 Provider 边界也先失败再通过。 |
| 修复后的定向入口 | `node test/lead-discovery/company-provenance.test.mjs` 12 项通过，`node test/lead-discovery/trade-evidence.test.mjs` 4 项通过，`npm run test:discovery-model` 4 项通过。发现管线、贸易归并及 JSON 仓库脚本与 `npm run test:prospect`、`npm run test:keywords` 均退出 0。 |
| 干净源码快照 `npm ci --offline --no-audit --no-fund`、`npm test` | Node.js 24.14.0、npm 11.9.0。基线与收尾版本均退出 0。收尾通过 22 个 Lead Discovery 单元脚本、5 个既有集成或回归入口、4 个共享证据用例、4 个前端投影用例和全部 44 个运行时用例。 |
| Node.js 18.0.0 兼容性 | 直接执行 `company-provenance.test.mjs`、`trade-evidence.test.mjs`、`discovery-model.test.mjs` 和 `capability-state.test.mjs`，分别通过 12、4、4、44 项，均退出 0。 |
| `npm run test:discovery-browser` | 实际 Chromium 在 1440px、390px 下均通过并退出 0，各用独立临时索引。保留原有联系渠道、人工拒绝、0/缺失分数、所在地和目标市场检查。无页面脚本错误，无 `/api/prospect-details` 请求。 |
| 同样本运行基线和收尾版本 | 临时 `node compare.mjs <基线源码快照> <收尾源码快照>` 退出 0。两版均生成 60 个查询，实际执行 4 次搜索、1 次抓取和 1 次贸易查询。两个同域搜索命中产生一个 Alpha Lead，且只抓取 `/products`。Alpha 和贸易企业的分数分别为 71 和 72，资格均为 `verified`。旧产品词、企业 ID、Lead 关联、评分分项和旧贸易证据 ID、原始时间及引用逐项相等。独立运行的随机 ID 各自在本次运行的引用中核对。 |

### 固定样本 JSON 摘录

以下值来自同样本对照的收尾版本。贸易来源的证据 ID 在 JSON 往返后可解析。每项产品均关联两个源记录。

```json
{
  "origin": "fixture",
  "alpha": {
    "otherCompanyContact": {"value": "sales@beta.example", "canonical": false, "legacyStatus": "unverified"},
    "location": {"country": "unknown", "city": "unknown", "address": "unknown"}
  },
  "productFacts": [
    {"value": "stainless steel kitchen sink", "status": "supported", "provider": "fixture-products-api", "sourceRecordIds": ["row-1", "row-2"], "evidenceIds": ["ev_b6d4bba7-b05d-4cc2-99d0-8495d519f5d7", "ev_b6574c49-ae2e-4868-a5a6-34525ac8da8c"]},
    {"value": "bathroom sink", "status": "supported", "provider": "fixture-products-api", "sourceRecordIds": ["row-1", "row-2"], "evidenceIds": ["ev_34dfebca-d72a-42ea-9d09-8fc5dff69bd0", "ev_cf440b43-374f-4d96-b535-508f75de6323"]}
  ],
  "contactObservations": [
    {"value": "SALES@example.test", "id": "contact_1a89d18b-5d0d-4880-ae85-a191fb5f1400", "sourceRecordId": "row-1", "observedAt": "2024-01-02T03:04:05Z", "eventAt": "2024-01-01", "evidenceIds": ["ev_4cb0d65e-6f00-40ab-a201-0d567aabca73"]},
    {"value": "sales@example.test", "id": "contact_41846a7a-f6d0-4166-8d67-98ef9c58e02a", "sourceRecordId": "row-2", "observedAt": "2025-06-07T08:09:10Z", "eventAt": "2025-06-01", "evidenceIds": ["ev_0283b6bf-52bb-49f0-9a02-b1e98f180023"]}
  ]
}
```

### 剩余事项

真实 Provider、部署及人工业务验收尚未执行。真实 HS Provider 的规范证据需可信的原始采集上下文。旧 M0 索引中缺失的贸易来源仍缺少原始依据。

两版使用同一固定样本和各自的共享索引重复发现时，首轮返回样本贸易企业，次轮结果均未包含该企业。浏览器两种视口各用独立临时索引检查首次发现的完整详情。重复发现的索引行为留待 M1.3，跨企业身份及合并仍属 M1.2。本轮停在 M1.1 等待审查。

## M1.1 A 项包装层补修

本轮以 `codex/recon-m1-1` 的 `638fab944a40b834d2cee60b8d46e3a8809a1ac5` 为基线。隔离工作树起始干净，原工作区的 `.gitignore` 和 `docx/` 已保留。

在 Alpha 联系目录的固定样本中，普通 `div` 包住 Beta 标题和归属说明，邮箱及电话位于同一 `section` 的下一个 `div`。基线将 `sales@beta.example` 和 `+6567890123` 都标为 Alpha 的 `observed`。两条证据分别从 `Alpha LLC contact directory` 拼接邮箱链接和电话链接，遗漏了 Beta 的标题与说明。换成 `header` 或去掉包装，两个值在基线均已正确排除。

`contactEvidenceBlocks` 原先把归属说明段落计为包装层内容，关闭 `div` 时便丢失其中的标题和说明。补修后，只包含标题和归属说明的布局 `div` 会把这两类文本传给同一作用域内后续的联系区块。含联系链接或可见联系值的独立区块保留自身标签，`section` 结束时局部标签随作用域退出。Alpha 的规范集合排除明确属于 Beta 的值，旧扁平值及评分输入仍在。Beta 为页面主体时，两条联系仍为 `observed`，来源片段包含归属说明，采集时间保持为样本的 `2025-02-07T12:30:00Z`。

| 命令或检查 | 实际结果 |
| --- | --- |
| 修复前 `node test/lead-discovery/company-provenance.test.mjs` | 退出 1，共 20 项，16 通过、4 失败。普通和嵌套 `div` 均错误归属 Beta 联系，Beta 正向证据缺少说明，独立 Alpha 区块用例也因结果混入前一区块的 Beta 值失败。`header`、无包装、含链接的独立卡片和含可见邮箱的独立卡片对照通过。 |
| 修复后 `node test/lead-discovery/company-provenance.test.mjs` | 退出 0，共 20 项通过，含本轮新增的 8 项以及原有 B 项地址归属用例。正向对照保留 Alpha 区块的邮箱和电话，包括与页面域名不同、局部归属明确的邮箱。 |
| `node test/lead-discovery/discovery-pipeline.test.mjs` | 退出 0，原发现管线通过。Node.js 18.0.0 直接运行本脚本和归属测试入口也均退出 0。 |
| `npm ci --offline --no-audit --no-fund` 与 `npm test` | 在隔离源码快照中运行，Node.js 24.14.0、npm 11.9.0，均退出 0。22 个发现单元脚本、5 个集成或回归入口、4 个共享证据用例、4 个前端投影用例及 44 个运行时用例通过。原贸易证据 4 项通过。 |
| `npm run test:discovery-browser` | Chromium 的 1440px 和 390px 两个视口均通过，退出 0。两条同 URL 的贸易证据及各自时间仍可见，无页面脚本错误和 `/api/prospect-details` 请求。 |

真实 Provider、部署和人工业务验收尚未执行。共享索引重复发现时遗漏样本贸易企业的既有问题留待 M1.3。本轮以本地独立提交交付，停在 M1.1 等待审查。
