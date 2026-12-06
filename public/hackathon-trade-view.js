const yearSources = {
  synthetic: '合成样本',
  current_run: '本轮已核验',
  historical_r2: 'R2 历史快照',
  missing: '年度缺口'
};
const releaseLevels = {
  observed_stable_catalog: '前后目录观测稳定',
  direct_row_release: '行级发布身份已核验'
};
const reasonLabels = {
  MISSING_VERIFIED_YEAR: '缺少可比的核验年度',
  SLICE_NOT_RUN: '未取得该年度商品统计',
  WORLD_SLICE_NOT_RUN: '缺少 World 进口总额',
  NO_PRIOR_YEAR: '缺少上一年读数',
  NO_PREVIOUS_YEAR: '缺少上一年读数'
};

function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...children.flat().filter((child) => child != null));
  return node;
}

function metricValue(metric, unit) {
  if (metric.value === null) return '不可计算';
  if (unit === '%') return metric.value + '%';
  if (unit === '百分点') return metric.value + ' 个百分点';
  const [integer, fraction] = metric.value.split('.');
  const grouped = integer.replace(/\B(?=(?:\d{3})+(?!\d))/g, ',');
  return unit + ' ' + grouped + (fraction === undefined ? '' : '.' + fraction);
}

function metricItem(title, metric, unit) {
  const reason = Object.hasOwn(reasonLabels, metric.reason) ? reasonLabels[metric.reason] : null;
  return element('div', { class: 'trade-metric' }, element('dt', {}, title),
    element('dd', {}, metricValue(metric, unit),
      metric.value === null && reason ? element('small', {}, reason) : null));
}

function amountRow(title, metric, currency, series, maximum) {
  const amount = Number(metric.value);
  const useBar = metric.value !== null && Number.isFinite(amount) && amount >= 0;
  return element('div', { class: 'trade-amount' + (useBar ? '' : ' trade-amount-missing') },
    element('p', { class: 'trade-amount-label' }, title),
    element('strong', { 'data-trade-value': series }, metric.value === null ? '未取得'
      : element('data', { value: metric.value }, metricValue(metric, currency))),
    useBar ? element('meter', { class: 'trade-bar trade-bar-' + series, min: '0', max: String(maximum),
      value: metric.value, 'aria-hidden': 'true' }) : null);
}

function fields(rows) {
  return element('dl', { class: 'trade-source-fields' }, rows.map(([label, value]) =>
    element('div', {}, element('dt', {}, label), element('dd', {}, value == null ? '未知' : String(value)))));
}

function sourceDetails(year, mode) {
  if (mode !== 'internal' || !year.sourceDetails || !Object.hasOwn(releaseLevels, year.releaseEvidenceLevel)
    || !['current_run', 'historical_r2'].includes(year.source)) return null;
  const detail = year.sourceDetails;
  return element('details', { class: 'trade-source', 'data-trade-source-details': year.year },
    element('summary', {}, '展开 ' + year.year + ' 年来源与记录'),
    fields([
      ['发布平台', detail.publisher], ['报告机构', detail.reportingAuthority],
      ['商品分类', detail.classification], ['估值', detail.valuation], ['币种', detail.currency],
      ['贸易制度', detail.tradeSystem === 'general' ? '一般贸易制度' : detail.tradeSystem],
      ['伙伴口径', detail.partnerRole === 'origin' ? '原产国' : detail.partnerRole],
      ['取证时间', detail.collectionTime], ['发布依据', releaseLevels[year.releaseEvidenceLevel]],
      ['行级发布 ID', detail.confirmedReleaseId]
    ]),
    year.records.map((record) => element('div', { class: 'trade-source-record', 'data-trade-record': record.partnerCode },
      element('strong', {}, ({ 0: 'World 汇总行', 156: '中国原产伙伴行' })[record.partnerCode] ?? '伙伴 ' + record.partnerCode),
      fields([['归档 ID', record.archiveId], ['行定位', record.location], ['金额证据 ID', record.fieldEvidenceId],
        ['取证时间', record.retrievedAt]]))));
}

function yearCard(year, mode, highestAmount) {
  const { world, china, share, yoy } = year;
  const missing = year.source === 'missing';
  const currency = mode === 'internal' ? year.sourceDetails?.currency ?? 'USD' : 'USD';
  return element('section', { class: 'trade-year', 'data-trade-year': year.year, 'data-trade-year-source': year.source,
    'aria-label': year.year + ' 年' },
    element('div', { class: 'trade-year-heading' }, element('h4', {}, String(year.year)),
      element('span', { class: 'trade-year-source' }, yearSources[year.source])),
    missing ? element('p', { class: 'trade-year-gap' }, '未取得年度商品统计。') : element('div', { class: 'trade-amounts' },
      amountRow('World 进口总额', world, currency, 'world', highestAmount),
      amountRow('中国原产进口额', china, currency, 'china', highestAmount)),
    element('dl', { class: 'trade-metrics trade-year-metrics' },
      metricItem('中国原产份额', share, '%'), metricItem('进口总额同比', yoy, '%')),
    sourceDetails(year, mode));
}

function partnersStatus(partners, mode) {
  const rejected = partners.status === 'failed' && partners.httpStatus === 400;
  const failure = mode === 'demo' ? '模拟全伙伴请求返回 HTTP 400。' : '全部伙伴请求返回 HTTP 400。';
  return element('div', { class: 'trade-partners', 'data-trade-partners': partners.status },
    element('h4', {}, '2024 年伙伴结构'),
    element('p', {}, (rejected ? failure + ' ' : '') + '伙伴构成、份额与排名未取得。'));
}

function renderStatistics(statistics) {
  const { scope, mode, years, partners, cagr, sharePointChange } = statistics;
  // Only meter geometry uses floating-point. All readable amounts come from the decimal strings.
  const highestAmount = Math.max(1, ...years.flatMap(({ world, china, source }) =>
    source === 'missing' ? [] : [Number(world.value), Number(china.value)].filter(Number.isFinite)));
  const sortedYears = [...years].sort((left, right) => left.year - right.year);
  return [
    element('div', { class: 'trade-scope' },
      element('p', {}, element('strong', {}, 'HS ' + scope.code), ' ' + scope.label),
      scope.scopeRelation === 'broader' ? element('p', {}, '统计商品范围比报告产品更广。') : null),
    element('figure', { class: 'trade-chart', 'aria-label': '年度进口金额' },
      element('figcaption', {}, '金额条共用同一刻度，年度缺口单独标出。'),
      element('div', { class: 'trade-years' }, sortedYears.map((year) => yearCard(year, mode, highestAmount)))),
    element('div', { class: 'trade-outcomes' },
      element('dl', { class: 'trade-metrics trade-trend' }, metricItem('2022–2024 年复合年增长率', cagr, '%'),
        metricItem('中国原产份额变化', sharePointChange, '百分点')),
      partnersStatus(partners, mode))
  ];
}

const feedback = {
  loading: '正在读取贸易统计…',
  empty: '这份报告的产品或目标国家没有匹配的贸易统计。',
  unauthorized: '令牌无效。请输入当前本机工作区令牌。',
  forbidden: '请从本机工作区页面读取内部统计。',
  'not-found': '当前服务未提供这份报告的贸易统计。',
  unavailable: '贸易统计暂不可用。',
  failed: '贸易统计读取失败。可以重试。'
};

export function renderHackathonTrade(section, snapshot) {
  if (!section || section.dataset.hackathonTrade !== snapshot.reportId) return;
  const { mode, status, statistics } = snapshot;
  const internal = mode === 'internal';
  section.dataset.tradeMode = mode;
  section.dataset.tradeStatus = status;
  section.querySelector('[data-trade-mode-label]').textContent = internal ? '本机内部研究' : '公开演示 · 合成数据';
  const message = section.querySelector('[data-trade-feedback]');
  message.textContent = status === 'ready' ? '贸易统计已载入。' : feedback[status] ?? '';
  message.classList.toggle('trade-visually-hidden', status === 'ready' || status === 'idle');
  const demo = section.querySelector('[data-trade-demo]');
  demo.hidden = !internal;
  section.querySelector('[data-trade-retry]').hidden = internal || !['failed', 'not-found'].includes(status);
  const content = section.querySelector('[data-trade-content]');
  content.setAttribute('aria-busy', String(status === 'loading'));
  content.replaceChildren(...(statistics ? renderStatistics(statistics) : []));
}

export function createHackathonTradeSection(reportId, controller) {
  const { protocol, hostname } = window.location;
  const localWorkspace = protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(hostname);
  const token = element('input', { id: 'trade-workspace-token', type: 'password', autocomplete: 'off', required: '',
    spellcheck: 'false', 'aria-describedby': 'trade-token-note', 'data-trade-token': '' });
  const submit = element('button', { class: 'trade-button trade-button-primary', type: 'submit' }, '读取内部统计');
  const form = element('form', { class: 'trade-token-form', 'data-trade-token-form': '' },
    element('label', { for: token.id }, '本机工作区令牌'),
    element('div', { class: 'trade-token-entry' }, token, submit),
    element('p', { id: 'trade-token-note' }, '只在本次读取中使用令牌。'));
  form.addEventListener('input', () => token.setCustomValidity(''));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!localWorkspace) return;
    if (!token.value.trim()) {
      token.setCustomValidity('请输入本机工作区令牌。');
      token.reportValidity();
      return;
    }
    const secret = token.value;
    token.value = '';
    controller.showInternal(secret);
  });

  const summary = element('summary', {}, '本机内部模式');
  const details = element('details', { class: 'trade-internal', 'data-trade-internal': '' }, summary, form);
  details.addEventListener('toggle', () => {
    if (!details.open) token.value = '';
  });
  const demo = element('button', { class: 'trade-button', type: 'button', 'data-trade-demo': '', hidden: '' }, '返回合成演示');
  demo.addEventListener('click', () => {
    details.open = false;
    token.value = '';
    controller.showDemo();
    summary.focus();
  });
  const retry = element('button', { class: 'trade-button', type: 'button', 'data-trade-retry': '', hidden: '' }, '重试读取');
  retry.addEventListener('click', () => {
    controller.showDemo();
    summary.focus();
  });

  return element('section', { class: 'hackathon-trade', 'aria-labelledby': 'hackathon-trade-title',
    'data-hackathon-trade': reportId, 'data-trade-mode': 'demo' },
    element('header', { class: 'trade-header' },
      element('div', { class: 'trade-title' }, element('h3', { id: 'hackathon-trade-title' }, '国家进口统计'),
        element('span', { class: 'trade-mode-label', 'data-trade-mode-label': '' }, '公开演示 · 合成数据')),
      element('div', { class: 'trade-controls' }, demo, localWorkspace ? details : null)),
    element('p', { class: 'trade-feedback', 'data-trade-feedback': '', role: 'status' }),
    retry,
    element('div', { 'data-trade-content': '', 'aria-busy': 'false' }));
}
