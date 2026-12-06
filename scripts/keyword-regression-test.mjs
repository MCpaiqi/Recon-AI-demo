import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { normalizeKeywordPlan } from '../public/keyword-model.js';
import { createDiscoveryController } from '../public/discovery-controller.js';

const plan = normalizeKeywordPlan({
  productName: '折叠收纳箱',
  primaryKeywords: [' foldable storage box ', 'Storage Bin', 'foldable storage box', '折叠收纳箱'],
  longTailKeywords: ['collapsible storage bins with lids'],
  buyerKeywords: ['storage bin importer', 'wholesale collapsible storage bins'],
  hsCodes: [
    { code: '3924.90.00', description: 'Other household articles of plastics', confidence: 'high' },
    { hsCode: '9403 70', label: 'Furniture of plastics', confidence: 0.42 }
  ],
  rationale: 'Use material and end use to verify the final tariff line.'
});

assert.deepEqual(plan.primaryKeywords, ['foldable storage box', 'Storage Bin'], '英文主关键词应去空格、去重');
assert.deepEqual(plan.buyerIntentKeywords, ['storage bin importer', 'wholesale collapsible storage bins'], '应兼容模型常见的采购词字段名');
assert.equal(plan.hsCodes[0].code, '39249000', 'HS 编码应归一化为纯数字');
assert.equal(plan.hsCodes[0].confidence, 0.9, '文字置信度应归一化为数值');
assert.equal(plan.hsCodes[1].code, '940370', '应兼容 hsCode 字段');
assert.equal(plan.hsCodes.length, 2);

const arabicPlan = normalizeKeywordPlan({
  primaryKeywords: ['\u062d\u0648\u0636 \u0645\u0637\u0628\u062e \u0645\u0646 \u0627\u0644\u0641\u0648\u0644\u0627\u0630 \u0627\u0644\u0645\u0642\u0627\u0648\u0645 \u0644\u0644\u0635\u062f\u0623'],
  buyerIntentKeywords: ['\u0645\u0633\u062a\u0648\u0631\u062f \u0623\u062d\u0648\u0627\u0636 \u0645\u0637\u0628\u062e']
});
assert.equal(arabicPlan.primaryKeywords.length, 1, 'Arabic keywords must survive normalization');
assert.deepEqual(arabicPlan.hsCodes, [], 'keyword plans may be useful even when HS classification is unavailable');

const html = await fs.readFile(new URL('../public/index.html', import.meta.url), 'utf8');
assert.match(html, /id="keyword-plan"/, '客户搜索页应包含关键词计划区域');
assert.match(html, /name="description"/, '潜客表单应支持产品描述');
assert.match(html, /name="country"[\s\S]*value="VN"/, '潜客表单应使用国家代码并包含 Vietnam');
assert.match(html, /name="hsCode"/, '潜客表单应支持可选 HS Code');
assert.match(html, /name="targetCompanyType"/, '潜客表单应支持目标客户类型');
const calls = [];
const discovery = createDiscoveryController({
  request: async (...args) => {
    calls.push(args);
    return { ok: true, run: { id: 'keyword-check', leads: [], companies: [], resultStatus: 'empty' } };
  },
  storage: () => ({ setItem() {} })
});
await discovery.startSearch({ product: 'stainless steel sink', description: 'kitchen use', country: 'VN',
  hsCode: '732410', targetCompanyType: 'importer' });
assert.deepEqual(calls, [['/api/lead-discovery', 'POST', {
  product: { name: 'stainless steel sink', description: 'kitchen use' }, country: 'VN',
  hsCode: '732410', targetCompanyTypes: ['importer']
}]], '客户搜索只调用 Lead Discovery Pipeline 并传递表单条件');

console.log('keyword regression: pass');
