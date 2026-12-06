import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { normalizeProspects, normalizeProspectDetails } from '../public/prospect-model.js';

const prospects = normalizeProspects({ items: [{
  companyName: 'Example Trading',
  type: 'Retailer',
  market: 'UAE',
  officialWebsite: 'example.com',
  score: 88,
  qualificationTier: 'probable',
  email: 'not-an-email',
  whatsapp: 'unknown'
}] });

assert.equal(prospects.length, 1);
assert.equal(prospects[0].name, 'Example Trading');
assert.equal(prospects[0].website, 'https://example.com/');
assert.equal(prospects[0].qualificationTier, 'probable');
assert.equal(prospects[0].email, null, '无效邮箱不能展示');
assert.equal(prospects[0].whatsapp, null, '未知号码不能展示');

const details = normalizeProspectDetails({
  linkedinUrl: 'https://www.linkedin.com/company/example-trading/',
  whatsappPhone: '+971 50 123 4567',
  businessEmail: 'sales@example.com',
  contactStatus: '待核验'
}, prospects[0]);

assert.equal(details.linkedin, 'https://www.linkedin.com/company/example-trading/');
assert.equal(details.whatsapp, '+971 50 123 4567');
assert.equal(details.email, 'sales@example.com');

const html = await fs.readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const app = await fs.readFile(new URL('../public/app.js', import.meta.url), 'utf8');
assert.match(html, /id="prospect-drawer-backdrop"/, '页面必须包含潜客详情抽屉');

assert.match(app, /qualificationTier/, 'prospect list must use verification tiers');
assert.match(app, /较高概率/, 'probable candidates must remain visible with a tier label');

console.log('prospect regression: pass');
