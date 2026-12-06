# Recon-AI M1.4 交接

日期 2026-12-02（香港时间）

**代码与固定样本验收完成，已推送 M1.4 任务分支，等待审查。真实 Provider 与人工业务验收待完成。**

## 基线与交付

| 项目 | 核对结果 |
| --- | --- |
| 实际起点 | fetch 后的 `origin/main` 为 `0694fc733252989cfdebdb1df5bcbff48b3e0979`，与规划基线一致。 |
| M1.3 验收 | `a0ea3bc6c0317ac77aafbd09411a45cc9ef83053` 是起点祖先。其与起点的文件差异只有新增 `docs/recon-m1-3-acceptance.md`。 |
| 分支 | 原有本地及远端 `codex/recon-m1-4` 均在起点，没有额外提交。沿用该分支，在独立工作树实施。 |
| 实现提交 | 本地 `f506b83bd6c628cc438401c365739d3574a37060`，推送后用 `git ls-remote --heads origin refs/heads/codex/recon-m1-4` 核对远端实现提交为同一 SHA。 |
| 验证快照 | 实现提交的源码树 `b92267008c59b38d8d715e6612cff86d4f11e4f5`。交接记录作为后继文档提交。 |
| 原工作区 | 原分支 `codex/recon-m0`，HEAD `e086bc431dad85b33e8c61062229384d4289fdd6`。已有 `.gitignore` 未暂存修改保留，Git blob 哈希 `52135302ced5063406fea3446e8164ab777ebe3f`。`docx/` 的 24 个原文件前后 SHA-256 一致。 |

[实现提交](https://github.com/MCpaiqi/Recon-AI/commit/f506b83bd6c628cc438401c365739d3574a37060) · [任务分支](https://github.com/MCpaiqi/Recon-AI/tree/codex/recon-m1-4) · [完整差异](https://github.com/MCpaiqi/Recon-AI/compare/0694fc733252989cfdebdb1df5bcbff48b3e0979...codex/recon-m1-4)

## 结果与审核行为

- `public/discovery-controller.js` 保留完整 run，管理搜索请求版本、当前显示版本和审核读写顺序。相同在途请求按完整表单载荷防重。表单改条件后允许主动提交。当前请求的完整或部分结果有可展示企业时整体采用。明确的 empty 同样采用，并清除旧公司与选择。不可用且没有可展示企业时，如果已有可用结果，则保留原结果的公司、HS、来源、详情和最近定位，另显示新尝试的原因。没有可用前次结果时，可展示本次已保存的不可用结果。HTTP、网络和非法响应保留原资料。
- `public/discovery-model.js` 保留 HS 原数组槽位，投影实际运行摘要、计划、执行和预算。计划和执行按 phase、queryId 对应，多个 Provider 各占一条。返回 0 与未知独立展示。企业事实、目标国关系、证据和人工审核沿各自原字段展示。未给出的位置、时间、分项和审核状态保持未知。历史无 URL 的来源可按 Provider、记录 ID 和原时间查阅。
- `public/app.js`、`public/index.html`、`public/styles.css` 将摘要、列表、详情、HS 和检索记录绑定到当前 run。企业详情及复选以 runId、companyId、leadId 定位，分别验证抽屉和内联详情。HS 全球码和目标国码共用原候选槽位和三态控件，提交前复核编码组合。摘要来自已保存的输入和运行时间。展开评分可见九个服务端分项。
- 审核使用现有会话和端点。同一页面内的同一 run 在 PATCH 至确认 GET 期间共用忙状态。切换企业时，回读保留当下选择和复选。关闭抽屉后保持关闭。401 后通过原登录窗口重新登录并读取状态。PATCH 已确认而 GET 失败时保留 PATCH 返回内容。响应丢失或错误 run ID 显示结果未确认，使用 GET 获取当前状态。服务端生成审核人及时间，Lead 机器资格、评分和发现事实沿用原记录。
- `src/lead-discovery/storage/json-lead-repository.js` 对同一绝对文件路径的审核读改写串行执行，沿用原子写入。两个 Repository 实例同路径共享队列，独立 run 可并行，写失败后队列继续。发现入口使用新 UUID 保存，现有 run 的生产写入走两个审核入口。该保护适用单进程，跨进程与多租户隔离留待后续。
- 浏览器仅保存 `recon-ai:last-discovery-run:v1` 的 `{version:1,runId}`。启动或重试通过原端点 GET 最近已采用结果，查询禁用浏览器响应缓存。404 只清除仍匹配的定位。暂时失败保留定位。同源可在服务重启后恢复磁盘内容，审核会话需要重新登录。在途任务、跨设备历史和后台续跑留待后续。

| 操作 | 原有端点与载荷 |
| --- | --- |
| 搜索 | `POST /api/lead-discovery`，沿用 `product`、`country`、`hsCode`、`targetCompanyTypes`。 |
| 回读 | `GET /api/lead-discovery/runs/:runId`。 |
| HS 审核 | `PATCH /api/lead-discovery/runs/:runId/hs/:candidateIndex`，`{status,reviewNote}`。状态为 `proposed`、`confirmed`、`rejected`。 |
| Lead 审核 | `PATCH /api/lead-discovery/runs/:runId/leads/:leadId`，`{status,reviewNote}`。状态为 `pending`、`approved`、`rejected`。 |

## 验收矩阵

| 编号 | 实测观察 |
| --- | --- |
| A1 | 控制器覆盖 A 迟到成功与迟到失败。Chromium 1440px 使用真实表单及实际 POST 延迟，证实同输入防重、改输入可提交、后返回的旧请求不改变新结果或最近 ID。 |
| A2 | 控制器覆盖迟到恢复成功和 404。Chromium 延迟启动 GET，提交新搜索后返回迟到的 404，观察到一次 GET、一次 POST，新 ID 保留。 |
| A3 | 不可用、HTTP 错误及异常结构保留整份 A 与业务身份。明确 empty 整体采用并清除旧选择。 |
| A4 | 审核可在 B 搜索期间更新仍显示的 A。B 一旦采用，A 的迟到回读失效。浏览器验证切换公司、关闭抽屉和内联详情，未发出旧详情补全请求。 |
| A5 | 同名不同公司经过排序、筛选和复选后，真实 PATCH 命中原 leadId。HS 有空槽位及重复全球码时，真实 PATCH 命中原槽位 2，槽位 1 审核保持原状态。 |
| B1 | 登录后 UI 完成 HS 三态往返，拒绝后刷新仍为拒绝。人工记录来源为 user，旧证据、时间及引用保留。 |
| B2 | UI 完成 probable Lead 的三态往返，列表、详情和刷新一致。资格、总分和实际分项保持原值。 |
| B3 | 登录前禁止提交。失效会话 PATCH 返回 401，重新登录只读取状态。审核确认 GET 期间两个入口都禁用，重复提交没有新增 PATCH。 |
| B4 | PATCH 200、确认 GET 503 后仍保留服务端审核，新一次读取只发 GET，HS 人工证据条数一致。 |
| B5 | 响应丢失、404、错误 run ID 及同 ID 截断响应有独立对照。未确认时重试走 GET，截断 GET 保留已确认的 PATCH 结果。 |
| B6 | 实际 loopback HTTP 并发写入 HS 和两个 Lead，三条审核均可在最终 GET 与磁盘读到。 |
| B7 | 磁盘回归以读屏障复现旧版覆盖。修复后同路径不同实例顺序写入，另一个 run 能在屏障期间完成，失败写入向调用者报错且后项继续。 |
| C1 | 实际 `page.reload()` 以及保留临时目录、同端口的服务重启，只 GET 同一条已保存结果。登录状态按原会话恢复规则处理。 |
| C2 | 控制器恢复 empty、unavailable 及缺新字段的历史 run。浏览器与实际 GET 对照历史资料，缺失业务状态显示未知，原 JSON 在读取后逐值一致。 |
| C3 | 控制器涵盖损坏定位、存储拒绝、404 前指针变更及临时 GET 错误与重试。 |
| D1 | 保留越南目标市场、已证实中国所在地、越南办事处和未知所在地等对照。分项 0 与缺失独立显示。probable Lead 通过审核后原资格及分数一致。 |
| D2 | 浏览器覆盖多类、多条联系方式、同 URL 双记录、无 URL 的规范及旧格式来源。HTML 备注以文本呈现。来源 ID、时间、观察状态保留。 |
| D3 | 已保存的检索计划、成功零返回、失败和预算跳过分别展示。旧数据缺少新字段时保持未知。实际检索记录在审核之后和恢复后逐值一致。 |

## 实际验证

| 检查 | 结果 |
| --- | --- |
| 开工基线 | Node.js 24.14.0、npm 11.9.0。本次基线 `npm test` 退出 0，含计数的输出共 297 项通过。新增回归在对应旧实现复现 HS 索引丢失和并发快照覆盖。 |
| 干净源码快照 | 从暂存树导出，`npm ci --offline --no-audit --no-fund` 退出 0，锁文件原样保留。 |
| 完整套件 | Node.js 24.14.0、npm 11.9.0，`npm test` 退出 0。含计数的输出共 321 项通过，包含 18 项控制器、13 项投影、3 项磁盘并发、新增真实 HTTP 和既有运行时回归。 |
| 最低运行时 | Node.js 18.0.0 从相同源码快照直接执行 `npm test` 对应的 40 个脚本，全部退出 0。该版本输出 Fetch 和测试运行器的实验性提示。 |
| Chromium | `npm run test:discovery-browser` 退出 0，Chrome 158.0.8127.37、Playwright Core 1.62.1。1440px 七组、390px 五组、1560px 一组，共 13 组。原有场景继续覆盖来源、拒绝状态、国家关系、贸易时间与缓存。 |
| Git 与语法 | 实施变更和暂存差异通过 `git diff --check`、`git diff --cached --check`，受影响 JS/MJS 通过 `node --check`。 |

单独复跑可用 `npm run test:discovery-controller`、`npm run test:discovery-model`、`node --test test/lead-discovery/m14-review-concurrency.test.mjs`、`node test/runtime/discovery-review.test.mjs`。浏览器复跑可使用已安装 Chromium，并指定 `RECON_PLAYWRIGHT_MODULE` 与 `RECON_CHROMIUM_PATH`。fixture 使用临时运行目录及独立索引，浏览器仅访问本机回环应用。

## 本机 HTTP 证据

以下为最终 1440px 浏览器跑次的脱敏记录。UI 实际发出 PATCH 并比较确认 GET，刷新再次显示 rejected。该跑次共观察到 1 次发现 POST、7 次审核 PATCH（其中 1 次 401）和 11 次运行 GET。响应中的审核者已脱敏。最终磁盘和 GET 相同，同源重启后再次恢复。恢复和重试只发 GET。

```json
{
  "runId": "ee7923cb-026a-4af9-9b14-ffb63655e33a",
  "companyId": "company_f4f5851cfa6765759a8bd9b0",
  "leadId": "f2f30939-88e1-4258-9c0b-5a3654015180",
  "candidateIndex": 0,
  "patch": {
    "path": "/api/lead-discovery/runs/ee7923cb-026a-4af9-9b14-ffb63655e33a/hs/0",
    "body": {
      "status": "rejected",
      "reviewNote": "Recheck tariff"
    }
  },
  "review": {
    "status": "rejected",
    "note": "Recheck tariff",
    "at": "2026-12-02T15:08:36.560Z",
    "reviewedBy": "temporary fixture account"
  },
  "origin": "user",
  "diskMatchesGet": true,
  "restartRecovered": true,
  "requestCounts": {
    "POST": 1,
    "PATCH": 7,
    "GET": 11
  }
}
```

本机并发测试先得到一次未认证 401 并确认原状态，随后并发发送三次认证 PATCH，均为 HTTP 200。最终 GET 与磁盘逐值相同。下列实际响应摘要包含三条审核及新增的人工证据。原公司、评分、贸易、来源记录和采集时间、计划、执行和预算通过逐值对照。

```json
{
  "fixture": "M14_HTTP_CONCURRENT",
  "runId": "ae379015-010f-4916-8c0c-e8215aa8c0bf",
  "candidateIndex": 0,
  "companyId": "company_2c40bb23f24820ff9523d531",
  "leadIds": [
    "764daca8-0863-4e6b-87d6-8a5ccbdae4fb",
    "a0afff4a-2e2c-462b-aae9-b84fb00efbce"
  ],
  "statuses": [
    "confirmed",
    "approved",
    "rejected"
  ],
  "reviewTimes": [
    "2026-12-02T15:08:56.782Z",
    "2026-12-02T15:08:56.788Z",
    "2026-12-02T15:08:56.793Z"
  ],
  "manual": {
    "id": "ev_hs_ac6eb88b634e71c73091492e5add2c9a",
    "origin": "user"
  },
  "budgetUsage": {
    "search": 1,
    "page": 1
  },
  "unchangedOriginalEvidence": 33
}
```

## 待完成验收

真实 Provider 调用按任务书第 8 节等待单独授权。人工业务验收和部署也待完成。

获得授权后，在隔离 live 目录运行一次「不锈钢厨房水槽 → 越南进口商或经销商」，明确材质和厨房用途。沿用搜索至多 24、网页获取至多 40、总并发 3、同主机 1、主动期限 180 秒的上限，配置更低时采用较低值。收费贸易接口保持现有授权范围。记录实际用量、模型回退、结果状态及缺口，按 API 原顺序取前 10 家，不足取全部。人工逐家复核主体、所在地或办事处及进口关系、商品、角色、来源和时间、联系归属及结论。联系方式的可达性待核验。本轮交付停在 M1.4 审查。
