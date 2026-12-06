import { isCompanyId, isDossierId, isRunId } from './company-dossier.js';
import { isMarketReportId } from './market-report-model.js';

const idChecks = { marketReportId: isMarketReportId, discoveryRunId: isRunId, companyId: isCompanyId, dossierId: isDossierId };
const modes = new Set(['fixture', 'local_template', 'openai']);

function readIds(values) {
  const ids = {};
  for (const [key, valid] of Object.entries(idChecks)) {
    const value = values?.[key];
    if (value == null) continue;
    if (!valid(value)) return null;
    ids[key] = value;
  }
  if ((ids.dossierId && !ids.companyId) || (ids.companyId && !ids.discoveryRunId)) return null;
  return ids;
}

export function h2Route(location) {
  const { hash, searchParams } = new URL(location);
  const view = hash.slice(1);
  if (!['research', 'prospects', 'outreach'].includes(view)) return null;
  const keys = view === 'research' ? ['marketReportId', 'marketReport'] : Object.keys(idChecks);
  const params = Object.fromEntries(keys.filter((key) => searchParams.has(key)).map((key) => [key, searchParams.get(key)]));
  if (keys.some((key) => searchParams.getAll(key).length > 1)
    || (params.marketReport != null && params.marketReportId != null)) return { view, invalid: true };
  const ids = readIds(params.marketReport != null ? { marketReportId: params.marketReport } : params);
  if (!ids || (view === 'outreach' && !ids.dossierId)) return { view, invalid: true };
  return { view, ids };
}

export function h2Path(values, view) {
  const ids = readIds(values);
  if (!ids) return '/';
  const params = new URLSearchParams(view === 'research' && ids.marketReportId
    ? { marketReport: ids.marketReportId } : ids);
  const query = params.toString();
  return '/' + (query ? '?' + query : '') + (view === 'overview' ? '' : '#' + view);
}

export async function readOutreachContext(request, values) {
  const ids = readIds(values);
  if (!ids) throw new Error('链接中的记录 ID 无法识别。');
  const response = await request('/api/outreach/context?' + new URLSearchParams(ids));
  const context = response?.context;
  const resolved = context && readIds(context);
  if (response?.ok !== true || typeof context !== 'object' || Array.isArray(context) || !resolved || Object.keys(idChecks).some((key) =>
    ids[key] !== resolved[key] && (ids[key] !== undefined || key !== 'marketReportId' || !ids.discoveryRunId))) {
    throw new Error('服务返回的上下文与链接不一致。');
  }
  return context;
}

export function reportMatchesDraft(context, fields) {
  const normalize = (value) => typeof value === 'string' ? value.trim().normalize('NFC').replace(/\s+/gu, ' ').toLowerCase() : '';
  return Boolean(context?.marketReportId && context.country?.code && context.product
    && normalize(context.product) === normalize(fields.product) && context.country.code === fields.country);
}

export function createOutreachDraftController({ request, onChange = () => {} }) {
  let selected = null;
  let revision = 0;
  let state = { status: 'idle', draft: null, error: null };
  const update = (next) => {
    state = next;
    onChange(state);
  };

  function select(values) {
    const ids = readIds(values);
    const next = ids?.dossierId ? ids : null;
    if (JSON.stringify(selected) === JSON.stringify(next)) return;
    selected = next;
    revision++;
    update({ status: 'idle', draft: null, error: null });
  }

  async function generate(supplier) {
    if (!selected || state.status === 'loading') return;
    const current = ++revision;
    const previous = state.draft;
    update({ status: 'loading', draft: previous, error: null });
    try {
      const response = await request('/api/outreach/draft', 'POST', { ...selected, supplier, language: 'English' });
      if (current !== revision) return;
      const draft = response?.draft;
      if (response?.ok !== true || !modes.has(draft?.generationMode)
        || typeof draft.emailDraft?.subject !== 'string' || !draft.emailDraft.subject.trim()
        || typeof draft.emailDraft?.body !== 'string' || !draft.emailDraft.body.trim()
        || JSON.stringify(readIds(draft)) !== JSON.stringify(selected)) {
        throw new Error('服务返回的草稿与当前档案不一致。');
      }
      update({ status: 'ready', draft, error: null });
    } catch (error) {
      if (current !== revision) return;
      update({ status: 'failed', draft: previous, error: error?.message || '暂未取得草稿。' });
    }
  }

  return { select, generate, snapshot: () => state };
}
