import { outreachError, outreachIdFields, resolveOutreachContext } from '../outreach/context.js';
import { generateOutreachDraft } from '../outreach/draft.js';

const contextPath = '/api/outreach/context';
const draftPath = '/api/outreach/draft';

export async function handleOutreachRoute(req, res, dependencies) {
  const { readBody, sendJson, allowDraftAttempt = () => true } = dependencies;
  const [path, query] = req.url.split(/\?(.*)/s, 2);
  if (path !== contextPath && path !== draftPath) return false;
  const method = path === contextPath ? 'GET' : 'POST';
  const controller = new AbortController();
  const disconnect = () => { if (!res.writableEnded) controller.abort(); };
  res.once('close', disconnect);
  if (res.destroyed) disconnect();
  const send = (status, value, headers = {}) => {
    if (!res.destroyed && !controller.signal.aborted) sendJson(res, status, value, { 'Cache-Control': 'private, no-store', ...headers }, req);
    return true;
  };
  const deny = (status, code, error, headers) => send(status, { ok: false, code, error }, headers);
  try {
    if (req.method !== method) return deny(405, 'OUTREACH_METHOD_NOT_ALLOWED', 'This outreach endpoint requires ' + method + '.', { Allow: method });
    if (path === contextPath) {
      const entries = [...new URLSearchParams(query)];
      if (entries.some(([key]) => !outreachIdFields.includes(key)) || new Set(entries.map(([key]) => key)).size !== entries.length) {
        return deny(400, 'INVALID_OUTREACH_QUERY', 'Use each saved context ID at most once.');
      }
      const context = await resolveOutreachContext(Object.fromEntries(entries), dependencies);
      return send(200, { ok: true, context });
    }
    if (query) return deny(400, 'INVALID_OUTREACH_QUERY', 'Place the outreach draft inputs in the JSON body.');
    if (!allowDraftAttempt(req)) {
      return deny(429, 'OUTREACH_RATE_LIMITED', 'Too many outreach requests. Try again shortly.', { 'Retry-After': '60' });
    }
    let body;
    try {
      body = await readBody(req);
    } catch (error) {
      if (error.statusCode === 413) throw outreachError(413, 'OUTREACH_BODY_TOO_LARGE', 'The draft request is too large.');
      throw outreachError(400, 'INVALID_OUTREACH_DRAFT', 'Expected a valid JSON draft request.');
    }
    // Paid synthesis has no HTTP entry point. The isolated runner supplies its own approved model operation.
    const { reportRepository, leadRepository, dossierRepository, evidenceOrigin } = dependencies;
    const draft = await generateOutreachDraft(body, { reportRepository, leadRepository, dossierRepository, evidenceOrigin }, { signal: controller.signal });
    return send(200, { ok: true, draft });
  } catch (error) {
    if (error.outreachCode) return deny(error.statusCode, error.outreachCode, error.message);
    return deny(500, 'OUTREACH_CONTEXT_UNAVAILABLE', 'The saved outreach context could not be read.');
  } finally {
    res.removeListener('close', disconnect);
  }
}
