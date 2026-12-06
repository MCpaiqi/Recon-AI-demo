# Recon-AI M1.3 最终代码审查与验收记录

日期：2026-12-02（香港时间）

## 验收结论

**M1.3 的代码与固定样本验收通过。最后一项 R1 税号司法区问题可以关闭；本次限定范围复核未发现需要继续阻塞合并的缺陷。建议将 `codex/recon-m1-3` 合并到 `main`，作为下一里程碑的起点。**

本结论包含此前已复核的 R2–R6，以及本轮税区身份增量修复。真实 Provider、部署、人工业务验收继续分别列为待完成；代码验收通过不等于这些项目已经执行。

## 1. 审查对象与远端状态

| 项目 | 核实结果 |
|---|---|
| 仓库 | `MCpaiqi/Recon-AI` |
| 任务分支 | `codex/recon-m1-3` |
| 审查 HEAD | `a0ea3bc6c0317ac77aafbd09411a45cc9ef83053` |
| 本轮补修基线 | `bcff555584fd0df147dd546d93b5421fd7bdd9af` |
| 本轮变更 | 10 个文件；相对补修基线新增 1 个提交 |
| 源码核对 | 116 个受跟踪文件逐一核对 Git blob SHA；审查后源码哈希未改变 |
| 审查结束时 main | `150ba312a0c7048f99a7782eaa95f05c07161496` |
| 与 main 的关系 | 任务分支领先 3 个提交、落后 0 个；main 是其祖先 |

引用：[当前提交](https://github.com/MCpaiqi/Recon-AI/commit/a0ea3bc6c0317ac77aafbd09411a45cc9ef83053)、[本轮补修差异](https://github.com/MCpaiqi/Recon-AI/compare/bcff555584fd0df147dd546d93b5421fd7bdd9af...a0ea3bc6c0317ac77aafbd09411a45cc9ef83053)、[本阶段相对 main 基线的完整差异](https://github.com/MCpaiqi/Recon-AI/compare/150ba312a0c7048f99a7782eaa95f05c07161496...a0ea3bc6c0317ac77aafbd09411a45cc9ef83053)。

本轮为只读审查，未修改或合并远端分支。用户原 Windows 工作区 `.gitignore` 与 `docx/` 的保护情况依据用户交接；审查方核对的是 GitHub 提交源码快照。

## 2. R1 的关闭依据

### 合法旧身份保留

原 profile 的全部证据引用仍然保留、且符合既有来源绑定规则时，`retainIdentityProfile()` 保留原 profile；索引隔离相应保留公司 ID。

除了原始反例外，独立对照还使用 **bcff555 的真实贸易管线生成的旧格式对象**，没有预先加入新税区字段。经过 JSON 往返、删除无关 fixture 观察后，修复版保留 `tax:sg:12345678`、历史公司 ID，身份匹配仍为 `same`。这证明修复不依赖旧数据事先拥有新字段。

对应：[company-identity.js](https://github.com/MCpaiqi/Recon-AI/blob/a0ea3bc6c0317ac77aafbd09411a45cc9ef83053/src/lead-discovery/company/company-identity.js)、[indexed-company.js](https://github.com/MCpaiqi/Recon-AI/blob/a0ea3bc6c0317ac77aafbd09411a45cc9ef83053/src/lead-discovery/storage/indexed-company.js)。

### 税区、进口国和完整税号分别保存

新记录将以下事实分别保存并绑定来源：

```json
{
  "importerCountry": "VN",
  "importerTaxCountry": "SG",
  "importerScopedTaxId": "tax:sg:12345678"
}
```

身份生成与过滤后的重建使用相同的 scoped 税号事实。原始 Provider、源记录 ID、来源环境、证据 ID、采集时间和事件时间可以追溯。独立样本确认 `2025-02-09T22:14:00+07:00` 的原时间字符串在索引往返后不被重写。

无独立税区申报时，沿用既有进口国回退规则，并在证据中明确说明依据；显式申报无法识别时，保留原申报值，不把进口国补造成税区。没有 URL、但有 Provider + 源记录 ID 的合法来源继续受支持；连 URL 和源记录 ID 都没有时，不把新税务事实提升成可核验身份。

对应：[importer-normalizer.js](https://github.com/MCpaiqi/Recon-AI/blob/a0ea3bc6c0317ac77aafbd09411a45cc9ef83053/src/lead-discovery/acquisition/importer-normalizer.js)、[trade-importer-company-adapter.js](https://github.com/MCpaiqi/Recon-AI/blob/a0ea3bc6c0317ac77aafbd09411a45cc9ef83053/src/lead-discovery/acquisition/trade-importer-company-adapter.js)。

### 未放宽旧数据和企业分离边界

- 真正混合的旧索引在丢失部分身份引用、且缺逐值税区证据时，保留未知；不通过裸税号、进口国或企业名称推造税区。
- fixture 证据不能补足 live 的身份。相同 Provider/源记录 ID 的混合对照中，过滤后只保留 live 的 scoped 税号及其引用。
- 相同裸税号、不同司法区的记录保持不同企业；不同税号和不同组织 ID 的记录也保持独立。
- 同一源行重复出现、或者 `SG` 与 `Singapore` 等价申报，仍为一家公司、一笔出货、50 USD。
- 网页组织 URI、Provider 组织 ID 命名空间和现有事实冲突边界继续成立。

对应：[importer-aggregator.js](https://github.com/MCpaiqi/Recon-AI/blob/a0ea3bc6c0317ac77aafbd09411a45cc9ef83053/src/lead-discovery/acquisition/importer-aggregator.js)、[税区默认回归](https://github.com/MCpaiqi/Recon-AI/blob/a0ea3bc6c0317ac77aafbd09411a45cc9ef83053/test/lead-discovery/m13-tax-jurisdiction.test.mjs)。

### 保存、缓存和审核一致

本次全量回归中的真实应用 HTTP 固定样本完成：首次 POST、无新增 Provider 记录时的缓存复用 POST、磁盘 JSON、GET、认证审核 PATCH，以及审核后的磁盘/GET 对照。公司 ID、三个税务/进口事实及原始证据保持一致；审核只改变允许的审核字段，第一次 POST 的历史 run 也保持原样。

对应：[运行时验收用例](https://github.com/MCpaiqi/Recon-AI/blob/a0ea3bc6c0317ac77aafbd09411a45cc9ef83053/test/runtime/capability-state.test.mjs)。

## 3. 实际验证结果

审查环境：Node.js 24.22.3、npm 11.19.1。按锁文件执行离线安装，未使用真实业务 Provider。

| 验证组 | 本轮实际结果 |
|---|---|
| `npm ci --offline --no-audit --no-fund` | 退出 0，使用原锁文件 |
| 原始税区脚本 | 5/5 通过，脚本断言未改 |
| 上轮原样复现包 | 20/20 通过；与上项合跑为 25/25 |
| 此前 M1.2 独立反例 | 42/42 通过，只更换源码导入目录 |
| 完整 `npm test` | **297/297 通过，退出 0，0 失败、取消或跳过**；本次一次通过 |
| 独立身份邻接对照 | 4/4 通过，包括实际旧格式、未知旧税区、fixture 隔离和税区别名/特殊字符 |
| 独立来源与采集矩阵 | 7/7 通过；同一脚本在 bcff555 为 4 通过、3 失败 |

独立测试与项目默认测试存在覆盖重叠，本报告不把它们相加包装成一个新的总验收数字。

本次完整回归也覆盖此前出现过一次 socket 错误的 client-disconnect 用例，本轮该用例通过。这里仅报告本轮结果，不声称已定位或修复此前未稳定复现的测试时序问题。

## 4. 验证边界

- **Node 18：** 本审查环境没有可运行的 Node 18 二进制，因此未独立复跑。作者交接记录为 Node.js 18 的 36 个脚本通过。
- **Chromium：** 本审查环境缺少实际浏览器二进制，因此未独立复跑。作者交接记录为桌面/手机各四组通过。本次补修没有生产前端文件变化。
- **真实 Provider：** 未执行真实模型、搜索或贸易 API 验收。
- **部署：** 未执行部署验收。
- **人工业务验收：** 企业归属、业务适用性及联系方式归属/可达性仍需以真实资料核查。

这些项目继续沿原计划跟踪，不妨碍将已完成本阶段代码和固定样本验收的 M1.3 合并归档。

## 5. 合并与后续建议

建议的当前合并对象为：

```text
codex/recon-m1-3 → main
```

截至本次核实，main 为 `150ba31`，M1.3 分支为 `a0ea3bc`，领先 3 个提交、落后 0 个。一次正常合并即可纳入 M1.3 实现及两次补修，保留阶段审查记录。执行合并时重新核对实际远端 HEAD，遵循仓库的正常 PR/合并流程；原工作区已有修改继续保护。

合并完成后，以更新后的 main 作为下一里程碑的起点。M1.3 此轮无需追加新的修复任务；本次审查没有执行合并、部署或开始下一里程碑。

项目交接：[recon-m1-3-handoff.md](https://github.com/MCpaiqi/Recon-AI/blob/a0ea3bc6c0317ac77aafbd09411a45cc9ef83053/docs/recon-m1-3-handoff.md)。
