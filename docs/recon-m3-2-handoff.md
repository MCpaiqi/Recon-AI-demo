# Recon-AI M3.2 市场简报页面交接

2026-12-04。M3.2 在既有 `codex/recon-m3-2` 工作树交付。开工 fetch 后，远端实际为 `b2b506c6ef9cac0c5f2ca3c7f63ba92cab9d7985`。本地从 `f4322189b3fa86692724c8e76e0ecfefc43c57dc` 快进两笔，暂存区和已追踪工作树当时均无改动。任务基线包含 `origin/main` 的 `b07cba7678873aa7c0b4d9dc17d59af8003e5044` 与正式忽略规则 `10dbd60ce8150bed813e09f3e7c8cec8223a6dfe`。[任务分支](https://github.com/MCpaiqi/Recon-AI/tree/codex/recon-m3-2) · [设计与验收矩阵](superpowers/specs/2026-12-04-m3-2-market-brief-page-design.md)

## 页面与接口

- 「市场调研」使用 `POST /api/market-research`。普通提交可命中缓存，显式重新采集取本次报告保存的输入。HTTP 200 的 `unavailable` 作为新报告展示。请求失败时，页面保留报告和恢复指针，提示本次用量未确认。
- 表单草稿、本次报告、正在查看的版本及当前请求各自管理。不同输入可取代在途请求，较早的响应无法移动本次报告或写入指针。恢复、版本导航和读取重试均按精确 ID 发 GET。旧配方重新采集可以进入当前配方的新系列。
- 报告呈现后端业务状态、独立来源分组、逐值引文、数字统计期及范围、来源归属、缺口和待验证事项。本次 POST 收据与正在查看版本的历史生成用量分别标注。费用和缺失元数据保留未知。

| 文件 | 职责 |
| --- | --- |
| `public/market-report-model.js` | 投影 v1 schema，保留全部引文及后端数值、状态与归属，校验结构和来源链接。 |
| `public/market-research-controller.js` | 管理意图顺序、POST 收据、按 ID 读取与会话恢复。 |
| `public/market-report-view.js`、`public/app.js`、`public/index.html`、`public/styles.css` | 原生市场表单和局部渲染，支持定位来源、键盘操作和移动端换行。 |
| `test/frontend/market-*`、`package.json` | 投影、控制器和真实 Chromium 验收入口。 |
| `scripts/report-regression-test.mjs`、`scripts/security-regression-test.mjs` | 保留旧报告归一化、HTTP、响应头检查，将页面布局与安全文本断言更新到当前渲染入口。 |
| `README.md`、本文 | 用户操作、接口兼容和本轮验证记录。 |

## A–H 验收

| 组 | 实际覆盖与结果 |
| --- | --- |
| A | 正式忽略提交在任务基线内。原工作区开工时 `.gitignore` 的暂存和未暂存差异均已为空，且 Git 实际使用的 `info/exclude` 已含 `/docx/`。备份后复核全量文件，详见下节。 |
| B | 实际 Chromium 用同一产品查询 VN 和 SA，分别核对请求体、ID、市场和统计期。空窗口省略，未支持的国家原文保留，示例及切页无 POST，旧 `/api/research` 页面调用为零。 |
| C | 固定样本与页面覆盖 `complete`、`partial`、`unavailable`，包括两组独立正文仍有搜索缺口。覆盖定性、冲突读数、预测、样本限定引用、零值、未知值、危险 URL 与外部文本。长引文和 URL 在移动端可阅读。 |
| D | 真实回环确认初次 POST 有实际采集，缓存和 GET 无新增采集。显式刷新可保存 `unavailable` 并给出同系列前驱。网络失败和 429 保留原报告并显示用量未确认，429 显示 `Retry-After`。冷启动、磁盘快照和旧报告时间均核对。 |
| E | 控制器实测 v3→v2→v1→v3 全为精确 GET。浏览器实测历史 404 后再次 GET、返回本次报告、v2 配方旧存档原对象及字节回读，以及刷新进入当前配方的新系列。 |
| F | 延迟替身与浏览器实测同输入只发一次，不同输入可覆盖在途意图，迟到成功、失败和恢复 404 无法采纳。表单修改、清空及版本读取均不回填或改写在途输入。 |
| G | 实际浏览器重载及同源服务重启后以 GET 恢复，重复进出幂等。当前恢复 404 清对应指针。控制器验证暂时读取失败保留原 ID、只读重试及存储拒绝时本页仍能工作。 |
| H | Chromium 1440px、390px 验证状态、长文本、键盘和证据链接。1560px 验证市场响应晚到时发现审核 textarea 的 DOM、值、选区和焦点均保留，且没有额外 PATCH。三套现有浏览器回归通过。 |

## 原工作区的 M0 收尾

原工作区仍为 `codex/recon-m3-1`，HEAD 为 `4cbd52fae49d991ddda004204a5bbda44d2bc53d`。开工无可清理的 `.gitignore` 差异，因此保留原文件和已生效的本地排除项。未执行单文件还原。仓库外备份包含 `.gitignore`、`exclude` 和逐路径 SHA-256 清单，位于本机 `%TEMP%/recon-m3-2-m0-3b476410952a419a911d22e638fb4b8c`。完工复核 `docx/` 下本轮起点的 62 个文件，其中 14 个 ZIP，路径及 SHA-256 逐一一致。全部 62 个路径的 `git check-ignore -v` 均指向实际的 `.git/info/exclude` 第 7 行。两份忽略文件与备份的 SHA-256 一致，原工作区的暂存及未暂存差异仍为空。

## 实际执行

| 命令或环境 | 结果 |
| --- | --- |
| `npm ci --offline --no-audit --no-fund` | 按锁文件安装成功。 |
| 基线 `npm test` | Node.js 24.14.0 / npm 11.9.0，513 项通过。 |
| `npm run test:market-report-ui` | 投影 5 项、控制器 6 项，全部通过。 |
| `npm run test:report` | 旧报告归一化和市场标题布局检查通过。 |
| `npm run test:runtime` | 99 项通过，含市场回环接口与持久化检查 23 项。 |
| 最终 `npm test` | Node.js 24.14.0 / npm 11.9.0，524 项通过，0 失败，默认命令均退出 0。 |
| 实际 Node.js 18.0.0 | 从当前 `package.json` 展开默认测试的 64 个 Node 入口，使用实际 v18.0.0 二进制执行，全部退出 0，TAP 522 项通过、0 失败。 |
| `npm run test:market-report-browser` | Chromium 158.0.8127.89，1440px、390px 和 1560px 的 6 个场景通过。 |
| `npm run test:discovery-browser` | Chromium 158.0.8127.89，1440px、390px、1560px 通过。 |
| `npm run test:company-dossier-browser` | Chromium 158.0.8127.89，1440px、390px、1560px 通过。 |
| `npm run test:company-research-batch-browser` | Chromium 158.0.8127.89，1440px、390px、1560px 通过。 |
| `node --check`、`git diff --check`、`git diff --cached --check` | 9 个改动的 JS 脚本与 Git 差异检查通过。 |

开发反例确认旧页面提交到 `/api/research`。投影和控制器测试先因模块缺失失败，再随实现通过。市场浏览器检查实际捕获上一版按钮的事件接线错误，并用精确 GET 和 404 重试覆盖修复。两个视口使用独立固定样本存储，分别验证首次采集及缓存命中。UI 回归中旧版标题和 HTML 转义断言已更新到当前页面，旧报告兼容检查继续执行。

验证使用隔离固定样本、回环 HTTP 和 Chromium。C1 禁用端口计量 P3、真实 Provider、人工业务核查、部署及后续里程碑独立登记。M3.2 停在任务分支等待审查。
