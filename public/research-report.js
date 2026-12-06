export function normalizeResearchReport(result) {
  const report = result?.report || result;
  if (!report || typeof report !== 'object' || Array.isArray(report)) return null;

  const text = (value, fallback = '') => typeof value === 'string' && value.trim() ? value.trim() : fallback;
  const resultStatus = ['complete', 'partial', 'empty', 'unavailable'].includes(report.resultStatus)
    ? report.resultStatus : null;
  const reasons = Array.isArray(report.reasons) ? report.reasons.map((reason) => ({
    code: text(reason?.code),
    message: text(reason?.message)
  })).filter((reason) => reason.code && reason.message) : [];
  const hasResult = !['unavailable', 'empty'].includes(resultStatus);
  const hasScore = report.score != null && report.score !== '' && Number.isFinite(Number(report.score));
  const score = hasResult && hasScore ? Math.max(0, Math.min(100, Number(report.score))) : null;
  const rawVerdict = hasResult ? text(report.verdict) : '';
  const verdict = rawVerdict && rawVerdict.length <= 12
    ? rawVerdict
    : score === null ? '' : score >= 80 ? '建议进入验证' : score >= 65 ? '建议谨慎验证' : '建议暂缓进入';

  let meta = text(report.meta);
  if (!meta && report.meta && typeof report.meta === 'object') {
    meta = [report.meta.horizon, report.meta.period, report.meta.timeframe, report.meta.generatedAt, report.meta.generated_at, report.meta.date]
      .filter((value, index, values) => (typeof value === 'string' || typeof value === 'number') && value !== '' && values.indexOf(value) === index)
      .join(' · ');
  }
  if (!meta) meta = '市场调研';

  const stringList = (value) => Array.isArray(value)
    ? value.map((item) => text(item) || text(item?.text) || text(item?.detail) || text(item?.title)).filter(Boolean)
    : [];
  const sources = hasResult && Array.isArray(report.sources) ? report.sources.map((source) => {
    if (typeof source === 'string') return { label: '参考来源', detail: source };
    return { label: text(source?.label) || text(source?.name) || '参考来源', detail: text(source?.detail) || text(source?.url) || text(source?.description) || '模型综合分析' };
  }) : [];

  return {
    title: text(report.title, '市场机会研究简报'),
    meta,
    market: text(report.market),
    resultStatus,
    reasons,
    verdict,
    score,
    summary: hasResult ? text(report.summary, '暂无摘要。') : '',
    recommendation: hasResult ? text(report.recommendation) || (rawVerdict.length > 12 ? rawVerdict : '') : '',
    signals: hasResult ? stringList(report.signals) : [],
    opportunities: hasResult ? stringList(report.opportunities) : [],
    risks: hasResult ? stringList(report.risks) : [],
    sources
  };
}
