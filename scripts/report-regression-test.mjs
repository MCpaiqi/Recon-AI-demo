import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { normalizeResearchReport } from '../public/research-report.js';

const longVerdict = '值得推进，但应聚焦GCC项目型与合规型需求，优先切入沙特、阿联酋、卡塔尔的工程、商业照明、户外照明和节能改造场景。';
const report = normalizeResearchReport({
  title: '中东LED灯具未来90天市场机会简报',
  meta: { horizon: '未来90天', generatedAt: '2026-08-03' },
  verdict: longVerdict,
  score: 84,
  summary: '中东LED灯具需求保持增长。',
  signals: [],
  opportunities: [],
  risks: [],
  sources: []
});

assert.equal(typeof report.meta, 'string', 'meta 必须归一化为可显示文本，不能渲染成 [object Object]');
assert.ok(report.verdict.length <= 12, 'verdict 必须是短标签，不能挤压标题');
assert.equal(report.recommendation, longVerdict, '长结论应该保留在 recommendation，而不是丢失');

const css = await fs.readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
const titleRowRule = css.match(/#view-research \.market-report-header \.market-card-title\s*\{([^}]*)\}/)?.[1] || '';
assert.match(titleRowRule, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto/, '标题栏必须为标题保留 minmax(0, 1fr) 的稳定宽度');

console.log('report regression: pass');
