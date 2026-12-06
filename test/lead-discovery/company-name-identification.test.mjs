import assert from 'node:assert/strict';
import { identifyCompanyName } from '../../src/lead-discovery/company/company-name.js';

const structured = identifyCompanyName({
  html: `
    <html><head><title>Wall switch socket price list</title>
      <script type="application/ld+json">{"@type":"Organization","name":"Nam Phuong Viet Technology JSC"}</script>
    </head><body><h1>Latest electrical equipment prices</h1></body></html>`,
  searchTitle: 'Wall switch socket price list',
  website: new URL('https://namphuongviet.vn/products/switches')
});

assert.deepEqual(structured, {
  name: 'Nam Phuong Viet Technology JSC',
  confidence: 1,
  source: 'structured_data'
});

const openGraph = identifyCompanyName({
  html: '<html><head><meta property="og:site_name" content="DoBo Vietnam"><title>Bảng Giá Thiết Bị Điện DoBo Hàn Quốc 2026</title></head></html>',
  searchTitle: 'Bảng Giá Thiết Bị Điện DoBo Hàn Quốc 2026',
  website: new URL('https://dobo.com.vn/bang-gia')
});

assert.deepEqual(openGraph, {
  name: 'DoBo Vietnam',
  confidence: 0.95,
  source: 'open_graph'
});

const footerIdentity = identifyCompanyName({
  html: '<html><head><title>Switch socket catalogue</title></head><body><footer>© 2026 Công ty Cổ phần Thiết Bị Điện Bến Thành. All rights reserved.</footer></body></html>',
  searchTitle: 'Switch socket catalogue',
  website: new URL('https://thietbibenthanh.com/catalogue')
});

assert.deepEqual(footerIdentity, {
  name: 'Công ty Cổ phần Thiết Bị Điện Bến Thành',
  confidence: 0.85,
  source: 'footer'
});

const titleIdentity = identifyCompanyName({
  html: '<html><head><title>Switch And Socket Faceplate - Zhejiang Lanbao Intelligent Technology Co., Ltd.</title></head></html>',
  searchTitle: 'Switch And Socket Faceplate - Zhejiang Lanbao Intelligent Technology Co., Ltd.',
  website: new URL('https://www.lanbao-intelligent.com/products/faceplate')
});

assert.deepEqual(titleIdentity, {
  name: 'Zhejiang Lanbao Intelligent Technology Co., Ltd.',
  confidence: 0.7,
  source: 'title'
});

const noisyTitle = identifyCompanyName({
  html: '<html><head><title>Just a moment...</title></head><body>Access denied</body></html>',
  searchTitle: 'Just a moment...',
  website: new URL('https://en.vietnamplus.vn/article')
});

assert.deepEqual(noisyTitle, {
  name: 'vietnamplus',
  confidence: 0.2,
  source: 'domain'
});

console.log('lead discovery company name identification: pass');
