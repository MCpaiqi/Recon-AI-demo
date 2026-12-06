# Recon-AI M2.2 单企业档案界面交接

## 基线与范围

2026-12-03 重新执行 `git fetch origin`。实际 `origin/main` 为 `38d2e291083f2d7db0bdb7951494d63a486c69bb`。用 `git merge-base --is-ancestor` 核对已包含 M2.1 的最终补修 `de35265a5fe7723d3a16785fc9df9cf385e4c6d5`。从该基线建立隔离工作树与 `codex/recon-m2-2`。基线 `npm test` 实测 369 项通过，退出 0。

| 改动文件 | 职责 |
| --- | --- |
| `public/company-dossier.js`、`public/discovery-model.js` | 档案结构、归属与证据投影，复用已有限制的来源和联系链接处理。 |
| `public/company-dossier-controller.js` | 研究、读取、恢复的请求归属，同一企业在途 POST 锁，独立版本状态和轻量浏览器指针。 |
| `public/discovery-controller.js` | 同 run 的更新修订号，及从完整结果生成的 `checkedLeads` 三项业务 ID 快照。 |
| `public/app.js`、`public/company-dossier-panel.js`、`public/index.html`、`public/styles.css` | 接线现有右栏和抽屉，独立渲染档案区域、异步状态、逐值来源、版本和审核快照。 |
| `test/frontend/company-dossier*.mjs`、`test/frontend/discovery-controller.test.mjs`、`test/runtime/provider-fixture.mjs` | 投影、竞态、恢复和本机 Chromium 回归。固定样本额外提供一条无 URL 贸易记录。 |
| `package.json`、`README.md`、本文 | 增加验收入口及使用说明。 |

## 用户操作与 HTTP

| 操作 | 请求 | 保存与复用 |
| --- | --- | --- |
| 选择、打开、过滤、排序、勾选、审核发现结果 | 沿用发现流程 | 档案 POST 计数为 0。 |
| 研究这家公司、按当前结果获取 | `POST /api/company-research`，`{runId, companyId, refresh:false}` | 服务端按当前输入复用或创建。回包可能是较早的已保存版本，沿用其 ID 和生成时间。 |
| 重新采集 | `POST /api/company-research`，`{runId, companyId, refresh:true}` | 显式分配独立采集额度。成功保存新不可变版本，部分采集失败可保存带有缺口及旧观察的 partial 版。 |
| 查看已保存档案、上一版、返回已知新版、重新读取、启动恢复 | `GET /api/company-research/:dossierId` | 读取返回的指定版本。 |
| 关闭抽屉 | 浏览器操作 | 收回当前显示权限。已发请求仍可能在服务端完成保存。 |

## 界面状态、版本和恢复

档案完整性分别呈现为核心资料齐全、资料不完整、未找到可用资料或暂无法形成档案。主体、目标国家关系和商品匹配各自带证据。企业所在地、办事处、进口商国家和出口、服务市场使用不同的事实字段。电话缺口与已有邮箱可同时显示。每项公开联系显示其原值、观察时间和自身引用。证据按 ID 保留原采集、发布和事件时间。搜索命中及预算限额在诊断区域独立呈现。

控制器用 `runId/companyId` 锁住并发 POST，Lead ID 保留为界面归属。同一 run 的内容被审核或回读更新时，发现修订号递增。请求还捕获选择和操作序号，GET 校验精确档案 ID。首次 POST 从合法回包确认采集环境。当前人工审核在原发现表单完成，档案查看使用 `sourceSnapshot.leads` 中与当前 Lead ID 对应的生成时快照。

`recon-ai:company-dossier-pointers:v1` 使用 `{schemaVersion:1,lastAdopted,scopes}`。按 `runId/companyId/evidenceOrigin` 保存最近 20 个范围。每个范围有 `viewed` 和 `newestKnown`，两者仅含 `{dossierId,version}`。`lastAdopted` 另存 Lead ID。历史回读可以更新 `viewed`，保留已知最高版本。浏览器只枚举自己已确认的指针及服务返回的上一版链接。

刷新后先恢复发现 run，再验证保存的企业和 Lead 后 GET 指定档案。1440px 和 390px 可通过提示打开抽屉，1560px 在右栏呈现。用户的新选择、研究或审核交互拥有当前界面。读取失败可用 GET 重试。404 比对请求启动时的指针写入状态，有其他已知可用版本时仍可读取。存储不可用时，本页面的研究和版本操作继续使用内存状态。浏览器恢复限于已经收到且采用成功的版本。

## 验收矩阵

| 编号 | 证据 |
| --- | --- |
| A1 | Chromium 排序、搜索过滤、勾选、选中和打开详情后 POST 为 0。另在真实审核 PATCH 及回读完成后核对 POST 仍为 0。 |
| A2 | Chromium 双入口只 POST 一次，键盘明确触发。A→B→A 在途锁仍生效。控制器断言刷新交叉点击及精确的三字段 body。 |
| A3 | Chromium 普通 POST 重复获取时完整回包相等，版本和 `generatedAt` 保持原值。 |
| A4 | 投影固定样本覆盖四种完整性和 complete + mismatched、邮箱存在且电话未知、评分 0。Chromium 展示 complete、partial 及受控回包中的 complete + 商品不符。 |
| A5 | 三种视口使用真实回环 HTTP 生成 v2 partial。原事实、联系观察、来源记录和时间一致，v1 仍由 GET 读出。 |
| A6 | 三种视口用真实存储失败 500 保留 v1。1440px 受控回包覆盖 429 与 Retry-After、断网和无效 JSON，每个操作只请求一次，保留原版本。 |
| B1 | 控制器覆盖同名异企、跨 run 同公司 ID、迟到成功和失败。Chromium 实际延迟 A 响应并采用 B，切回 A 只显示未采用状态，指针仍归 B。 |
| B2 | 控制器覆盖旧 GET 成功和 404 晚于新 POST，以及关闭后的启动恢复。Chromium 晚到的启动回读保持 B 的界面和指针。 |
| B3 | Chromium 把 A 的刷新响应延迟到人工审核完成，保留旧版快照和当前审核。显式按当前结果获取后保存了新版审核快照。现有服务回归还覆盖真实并发读取与审核。 |
| B4 | 投影和控制器拒绝错误 run、公司、档案 ID、非法或矛盾的 origin 及证据引用。1440px 注入另一家公司的成功回包时保留原版本。 |
| B5 | Chromium GET 回看 v1 并返回已知 v2。控制器验证显式普通 POST 可采用合法旧档案并保留已知最高指针。 |
| C1 | 三种视口均重启同源 fixture 服务再刷新浏览器，恢复 run 后 GET 档案。HTTP JSON 与已保存文件相符，生成与观察时间和审核快照保持一致。 |
| C2 | 启动 GET 500 后的重试、已有版 GET 断网后的重试均实际使用 GET。可读旧版保留。 |
| C3 | 控制器覆盖损坏指针、存储禁用、迟到 404、期间指针更新和 404 后可直接 GET 已知新版。 |
| D1 | Chromium 展示同 URL 的多个证据 ID、同值与大小写不同的多个联系 ID，并以原证据及时间核对逐值来源。 |
| D2 | Chromium 读取两条同 URL 贸易记录及无 URL 的 `row-unlinked`。纯投影验证 HS 来源、诊断搜索与企业事实的引用边界。 |
| D3 | Chromium 展示备注、档案抬头和来源片段中的 HTML 字符，相关节点中无 HTML 注入或带凭据的链接。纯投影检查危险协议及受限联系链接。 |
| D4 | 三种视口在等待研究时编辑审核备注和状态，响应到达后值与焦点保留，PATCH 为 0。1560px 额外覆盖迟到启动 GET 和手动 GET，保留同一表单。 |
| E1 | 发现控制器逐项断言三个业务 ID、快照独立性、同 run 审核保留和换 run 清理。Chromium 操作勾选、排序、过滤和审核，批量入口保持禁用。 |
| E2 | 三种视口将浏览器 POST、GET、刷新和重启前后的 run 与共享索引按字节比较。并发人工审核另测，快照和当前审核各自保留。 |
| E3 | 实际 Chromium 在 390px、1440px、1560px 验证抽屉和右栏的主要操作、按钮大小、无脚本异常及无横向溢出。旧详情 API 请求为 0。 |

## 固定样本与实际运行记录

### 固定样本响应

390px 的本机 HTTP 样本使用 run `910fd4d0-b020-4e56-942f-7c674f7793cd`、企业 `company_f4f5851cfa6765759a8bd9b0` 和 `fixture` 环境。首次 POST 返回 `26049119-0113-4d10-8bb1-7f9af08f29fa`（v1、complete、`2026-12-03T06:44:52.523Z`）。失败刷新后成功保存 `aa8f0256-2f8f-4275-b9ef-7244b26d1968`（v2、partial、`2026-12-03T06:44:53.002Z`），前序指向该 v1。两个响应与对应的磁盘 JSON 一致。两个版本的电话观察均用同一 ID `contact_bf30ab48-659d-45ea-a589-38d3bdc1bae5`、证据 `ev_583e09fb-d0bd-4116-ad01-f325f54aa69f` 和观察时间 `2026-12-03T06:44:51.072Z`。重启同源服务后回读 v2，原 run 和共享索引的文件字节逐一相同。

1440px 的无 URL 贸易记录为 `row-unlinked`，证据 ID `ev_trade_6c3fe29c268adc5fed690c96fbf44994`，事件时间 `2025-06-02`，原采集时间 `2025-06-08T08:09:10Z`。单企业档案同时保留同 URL 的其他贸易记录及各自的原始时间。

| Chromium 场景 | 档案 POST | 档案 GET | 浏览器审核 PATCH | 旧详情 API |
| --- | ---: | ---: | ---: | ---: |
| 390px 持久化流程 | 4 | 4 | 0 | 0 |
| 1440px 持久化流程 | 4 | 4 | 0 | 0 |
| 1560px 持久化流程 | 4 | 4 | 0 | 0 |
| 1440px 归属、贸易来源、审核及错误回包 | 9 | 4 | 2 | 0 |
| 1560px 延迟启动 GET 与审核草稿 | 1 | 2 | 0 | 0 |

### 完整回归

| 命令 | 实测结果 |
| --- | --- |
| `npm ci --offline --no-audit --no-fund` | 在基线 worktree 和最终暂存源码的干净 `git archive` 快照均退出 0，沿用锁文件。 |
| `npm test` | Node.js 24.14.0、npm 11.9.0。386 项通过，失败 0，退出 0。 |
| `npm run test:company-dossier` | 投影 3 项、档案控制器 13 项，退出 0。 |
| `npm run test:discovery-controller`、`npm run test:discovery-model` | 发现控制器 19 项、发现投影 13 项，均退出 0。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 修改的 JS/MJS 逐个检查，空白和暂存差异检查均退出 0。 |

### Node.js 18

使用实际 Node.js 18.0.0，在相同干净源码快照逐项运行由 `npm test` 展开的全部 50 个 Node 测试入口。计数结果为 384 项通过，失败 0，每个入口均退出 0。该版本有 Fetch 与测试运行器的实验性提示。

### Chromium

`npm run test:discovery-browser` 保留原 13 组场景，退出 0。 `npm run test:company-dossier-browser` 运行上表五组，退出 0。两套使用 Chromium 156.0.8078.4 和 Playwright Core 1.64.1。390px 和 1440px 额外验证键盘可打开抽屉，Tab 焦点留在抽屉，Escape 后回到原行入口。

截图位于 `C:/Users/paiqi/AppData/Local/Temp/recon-m22-final-screenshots`，包括 `390-dossier.png`、`1440-dossier.png`、`1560-dossier.png` 与 `1440-trade-sources.png`。完整命令输出位于同一用户临时目录的 `recon-m22-final-test.log`、`recon-m22-node18.log`、`recon-m22-discovery-browser.log` 和 `recon-m22-dossier-browser.log`。

## 工作区保护与交付

原工作区仍为 `codex/recon-m0`，HEAD 为 `e086bc431dad85b33e8c61062229384d4289fdd6`。按路径逐一核对 32 个 `docx/` 原文件以及原 `.gitignore` 的 SHA-256，文件集合和哈希一致。原 `.gitignore` 保持未暂存，原暂存区为空。任务工作树为 `C:/Users/paiqi/.codex/worktrees/recon-m2-2/Recon AI`。

代码与固定样本验收属于本轮交付。真实 Provider 调用、人工业务验收、批量研究、队列和部署留待后续。任务分支保留供审查。[GitHub 任务差异](https://github.com/MCpaiqi/Recon-AI/compare/38d2e291083f2d7db0bdb7951494d63a486c69bb...codex/recon-m2-2)

## M2.2 R1 跨标签页指针补修

### 审查基线与修复

审查基线为 `598131173b4c9f7b8e76008c700df647001ade5d`，任务分支为 `codex/recon-m2-2`。开工查询的任务分支远端引用与本地基线一致。原复现 ZIP 的 SHA-256 为 `E6A283BBC1C09332D58B30B7B0B544BB201AA1E046C743842C4D952C5360DB24`。

档案请求通过现有归属检查并成功采用后，控制器读取并校验当前 `localStorage`。以有效的共享快照合并 `runId/companyId/evidenceOrigin`，只将当前范围移到首位并更新 `viewed` 和 `lastAdopted`。同范围保留已确认的最高版本及其 ID，其他范围沿用共享存储中的最近顺序，满 20 项时按原规则淘汰。写入失败期间当前标签页已确认的更高版本保留在内存，之后只在采用同范围时参与合并。遇到无法读取的存储，页面保留响应及内存指针。404 清理继续对比请求启动时的存储值，迟到回包和来源隔离继续使用原有检查。

### 原复现包与默认回归

同一份未修改的 `run-review.mjs` 在两个 `git archive` 快照执行。基线实测 8 通过、2 失败，退出 1。补修实测 10 通过、0 失败，退出 0。基线中旧页 GET A/v1 后 `newestKnown` 由 v2 降到 v1，另一个用例中的 B 从 `scopes` 消失。补修后前者保留 v2 和对应 ID，后者保留 A、B。原包的八个正向对照全部通过。

默认档案控制器入口加入两条顺序反例，以及本页成功确认 v2、存储写入临时失败、另一页保存 B 后再读 v1 的测试。本轮档案控制器共 16 项通过，原有 13 项保留。

### 同源 Chromium 双页面

在一个 Chromium context 用两个 1560px 页面操作同一固定样本服务。一个页面依次 POST 保存 A/v1、A/v2、B/v1，另一个页面先持有 A/v1 的旧指针，再显式 GET A/v1。补修前实际浏览器场景退出 1，记录中最高版退回 v1，B 的记录消失。补修后观察到：

| 范围 | `viewed` | `newestKnown` |
| --- | --- | --- |
| A `company_f4f5851cfa6765759a8bd9b0` | v1 `bf70c84b-7266-4729-892a-39b867499854` | v2 `9daabc8b-916f-43f2-9023-9ce89712a0d0` |
| B `company_2c40bb23f24820ff9523d531` | v1 `5a6b9694-af6f-423c-a118-6e1c093e6640` | v1 `5a6b9694-af6f-423c-a118-6e1c093e6640` |

固定样本 run 为 `61c93fe1-9a09-46d3-a0b6-5abc876ee601`。最后采用的范围属于 A。旧页通过页面入口继续 GET A/v2 和 B/v1。写入页的档案 POST 共 3 次，旧页档案 GET 共 4 次（含用于建立旧指针的受控 500），档案 POST 为 0。无旧档案详情 API 请求、脚本错误或横向溢出。

### 最终验证

| 检查 | 结果 |
| --- | --- |
| `npm ci --offline --no-audit --no-fund` | 干净补修快照按原锁文件安装，退出 0。 |
| `npm test` | Node.js 24.14.0、npm 11.9.0，389 项通过、失败 0，退出 0。 |
| Node.js 18.0.0 | 同一快照逐项执行默认测试展开的 50 个 Node 入口，387 项通过、失败 0，所有入口退出 0。 |
| `npm run test:company-dossier`、`npm run test:discovery-controller`、`npm run test:discovery-model` | 档案投影 3 项、档案控制器 16 项、发现控制器 19 项、发现投影 13 项通过。 |
| `npm run test:discovery-browser` | Chromium 156.0.8078.4、Playwright Core 1.64.1，原 13 组通过，退出 0。 |
| `npm run test:company-dossier-browser` | 同一 Chromium 和 Playwright，原 5 组及新增 1560px 双页面场景通过，退出 0。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 变更脚本及差异检查均退出 0。 |

完整输出位于用户临时目录的 `recon-m22-r1-original-red.log`、`recon-m22-r1-verified-original.log`、`recon-m22-r1-verified-npm.log`、`recon-m22-r1-verified-node18.log`、`recon-m22-r1-verified-discovery-browser.log` 和 `recon-m22-r1-verified-dossier-browser.log`。浏览器截图位于 `C:/Users/paiqi/AppData/Local/Temp/recon-m22-r1-verified-screens`。双页面验收覆盖顺序操作，localStorage 的读取和写入跨标签页仍各自独立。

原始工作区保留 `codex/recon-m0` 的原 HEAD 与原未暂存的 `.gitignore`。本轮已逐个比对 `.gitignore` 和 `docx/` 34 个文件的 SHA-256，涵盖新上传的原复现 ZIP。所有值与补修开始时一致，原暂存区为空。真实 Provider、人工业务核查和部署未执行。停在 M2.2 补修审查。[R1 差异](https://github.com/MCpaiqi/Recon-AI/compare/598131173b4c9f7b8e76008c700df647001ade5d...codex/recon-m2-2)

## M2.2 R1-A 本页未写入新版的读取入口

### 基线与修复

审查基线 `9cff8fec669e4f276f6a869e16d5a065f2d39e71`，任务分支 `codex/recon-m2-2`。本地 HEAD 与实际远端任务引用在开工时一致。新复现 ZIP 的 SHA-256 为 `5577D6BF9FA28DF96B707EC8E8A4A8F945977E9D9506DC944B9439589DA8CF99`。

本页先确认 A/v2，存储写入失败并回看 A/v1。随后采用 B 的成功响应会更新本页的共享指针快照。若 A 的范围仍存在，选择 A 时按精确的 `runId/companyId/evidenceOrigin` 投影共享与本页未写入的已知最高版本，已有的“返回已知新版”按钮继续使用该版本的完整 ID 发出 GET。选择操作不发请求、不写存储。GET 仍校验档案 ID、版本及归属。有效的 404 清除相同 ID 的内存入口，共享指针清理沿用原有存储值比较防护。原 R1 合并和 20 项限制继续生效，缺席范围不会通过该投影恢复。

默认测试新增 B 普通 POST、B 历史 GET 两个顺序反例，验证切回 A 零请求、保留原查看版本、直接 GET 精确的 A/v2。另覆盖已投影版本收到 404，以及共享范围被移除时不恢复其入口。原有 16 项档案控制器用例保留。

### 验证结果

| 检查 | 实测结果 |
| --- | --- |
| `run-review.mjs` 原文件 | 用 Node.js 24.14.0 执行。审查基线 3 通过、2 失败，退出 1。补修后 5/5，退出 0，原三个正向对照通过。 |
| `run-original-review.mjs` 原文件 | 补修后 10/10，退出 0。原 R1 两个反例及八个正向对照通过。 |
| `npm ci --offline --no-audit --no-fund` | 在暂存源码的干净 `git archive` 快照按原锁文件安装，退出 0。 |
| `npm test` | Node.js 24.14.0、npm 11.9.0，393 项通过、失败 0，退出 0。 |
| 定向与兼容检查 | 档案控制器 20 项、档案投影 3 项、发现投影 13 项通过。实际 Node.js 18.0.0 的档案投影及控制器共 23 项通过。 |
| `npm run test:discovery-browser` | Chromium 156.0.8078.4、Playwright Core 1.64.1，原 13 组通过，退出 0。 |
| `npm run test:company-dossier-browser` | 同一 Chromium，原档案 5 组、R1 双页面及 R1-A 双页面共 7 组通过，退出 0。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 变更脚本及差异检查均退出 0。 |

1560px 双页面使用同一 Chromium context 及回环固定样本服务。临时阻止第一页写入档案指针后，真实请求确认 A/v2 并 GET 回到 A/v1。第二页保存 B，第一页恢复写入并普通 POST 采用 B。补修前，重新选择 A 后按钮等待超时，退出 1。补修后，选择 A 发出零请求，点击“返回已知新版”恰好发一次 GET，响应与原 A/v2 档案相同。实测运行 ID 为 `4046fe93-769d-49e9-a069-be0791554e62`，A/v1 为 `41b77f99-e4c0-4c03-bd05-60322a25a997`，A/v2 为 `b03d3da5-edfe-4cf8-8122-be431a3e2658`，B/v1 为 `0308628b-0119-486b-b00c-1271d9723167`，B 的共享指针保留。

执行输出在用户临时目录的 `recon-m22-r1a-baseline.log`、`recon-m22-r1a-review.log`、`recon-m22-r1a-original-review.log`、`recon-m22-r1a-npm.log`、`recon-m22-r1a-discovery-browser.log`、`recon-m22-r1a-browser-red.log` 与 `recon-m22-r1a-dossier-browser.log`。现有浏览器场景的截图位于 `C:/Users/paiqi/AppData/Local/Temp/recon-m22-r1a-screens`。

补修前后逐一比对原工作区 `.gitignore` 及 `docx/` 的 36 个文件，路径和 SHA-256 相同，原暂存区为空。Node.js 18 完整套件、真实 Provider、人工业务验收和部署本轮未执行。停在 M2.2 补修审查。[R1-A 差异](https://github.com/MCpaiqi/Recon-AI/compare/9cff8fec669e4f276f6a869e16d5a065f2d39e71...codex/recon-m2-2)

## M2.2 R1-A 的 404 版本回退

### 基线与变更

审查基线 `68d21a3288e37ecd96b774b0ebaf1635f827777f`。开工时本地 `codex/recon-m2-2` 与实际远端引用一致。复现 ZIP 的 SHA-256 为 `CF5FE173C1FAC937F32C0439EEDEA433D000917A2952EC8B226934C675FD4BD7`。

同范围未写入的最高版本收到有效 404 时，控制器清除该 ID。若当前已采用的档案仍有效且比剩余指针更新，就保留其版本与 ID 作为本页候选。随后 GET 历史版本时，已有 R1 合并逻辑可继续保留该候选。对当前档案本身确认 404 后，缓存内容仍可查看，但该档案失去作为回退候选的资格。迟到响应、共享存储清理、来源与企业范围隔离及 20 项限制沿用原有检查。仅清理未写入的 ID 时，共享存储保持原样。

### 实测

| 检查 | 实际结果 |
| --- | --- |
| `run-review.mjs` | 同一原始脚本在审查基线实测 2 通过、1 失败，退出 1。补修快照 3/3，退出 0。 |
| `run-r1a-review.mjs`、`run-r1-review.mjs` | 在同一补修快照分别 5/5、10/10，各退出 0。 |
| `npm ci --offline --no-audit --no-fund` | 在最终暂存代码的干净 `git archive` 快照按原锁文件安装，退出 0。 |
| `npm test` | Node.js 24.14.0、npm 11.9.0，395 项通过、失败 0，退出 0。默认回归新增有效 v2 回退操作链及已确认缺失的 v2 对照。 |
| Node.js 18.0.0 定向测试 | 实际执行档案投影 3 项、档案控制器 22 项，全部通过。发现投影另用 Node.js 24.14.0 执行 13 项，全部通过。 |
| `npm run test:discovery-browser` | Chromium 156.0.8078.4、Playwright Core 1.64.1，原 13 组通过，退出 0。 |
| `npm run test:company-dossier-browser` | 同一浏览器和 Playwright，8 组通过，退出 0。范围含本次 1560px 双页面历史版本导航。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 变更脚本及差异检查均退出 0。 |

Chromium 两页共享同一个 context。档案版本由回环固定样本服务生成，第一页临时阻止指针写入，另一页保存 B。第一次 GET A/v3 的 404 由浏览器测试路由注入，其他读取经过真实回环 HTTP。基线执行新增场景时，回看 v1 后找不到“返回已知新版”，退出 1。补修后 A/v3 返回 404，当前仍显示 v2。随后 GET v1，再点“返回已知新版”发出一次精确 GET v2，B 的指针保留。测试记录的请求顺序为 GET v3 → GET v1 → GET v2。

实际样本 run 为 `a863310a-7412-428e-a621-51fd77737d19`。A/v1 为 `071ed2c2-f45a-4b77-b7e7-be26b11091c5`，A/v2 为 `15bedbef-f467-4f5a-ac56-f9a491a6776d`，返 404 的 A/v3 为 `ee315061-1af0-404e-afa1-5f87890bec36`，B/v1 为 `54f07728-b24e-4f7e-9a9d-30f8764557b1`。运行日志位于用户临时目录的 `recon-m22-404-*.log`，截图位于 `C:/Users/paiqi/AppData/Local/Temp/recon-m22-404-screens`。

原工作区 `.gitignore` 的未暂存修改与 `docx/` 的 38 个文件逐一比对 SHA-256，均与开工时一致，原暂存区为空。本轮未执行 Node.js 18 全量回归、真实 Provider 调用、人工业务验收或部署。停在 M2.2 补修审查。[本轮差异](https://github.com/MCpaiqi/Recon-AI/compare/68d21a3288e37ecd96b774b0ebaf1635f827777f...codex/recon-m2-2)
