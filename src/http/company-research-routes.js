import { parseCompanyResearchInput, researchCompany } from '../company-research/service.js';
import { researchError } from '../company-research/source-company.js';

const researchPath = '/api/company-research';

export async function handleCompanyResearchRoute(req, res, { readBody, sendJson, allowResearchAttempt, research }) {
  const pathname = req.url.split('?')[0];
  const post = req.method === 'POST' && pathname === researchPath;
  const get = req.method === 'GET' && pathname.startsWith(researchPath + '/');
  if (!post && !get) return false;

  const controller = new AbortController();
  const disconnect = () => { if (!res.writableEnded) controller.abort(); };
  res.once('close', disconnect);
  if (res.destroyed) disconnect();
  const send = (status, payload, headers = {}) => {
    if (!res.destroyed && !controller.signal.aborted) sendJson(res, status, payload, { 'Cache-Control': 'no-store', ...headers }, req);
    return true;
  };
  try {
    if (get) {
      const dossier = await research.dossierRepository.getDossier(pathname.slice(researchPath.length + 1));
      return send(200, { ok: true, dossier });
    }
    if (!allowResearchAttempt(req)) {
      return send(429, { ok: false, code: 'RESEARCH_RATE_LIMITED', error: 'Too many company research requests' }, { 'Retry-After': '60' });
    }
    let body;
    try {
      body = await readBody(req);
    } catch (error) {
      if (error.statusCode === 413) throw researchError(413, 'RESEARCH_BODY_TOO_LARGE', 'Request body too large');
      throw researchError(400, 'INVALID_RESEARCH_REQUEST', 'Expected a valid JSON request body');
    }
    const input = parseCompanyResearchInput(body);
    const dossier = await researchCompany({ ...input, signal: controller.signal }, research);
    return send(200, { ok: true, dossier });
  } catch (error) {
    if (error.researchCode) {
      return send(error.statusCode, { ok: false, code: error.researchCode, error: error.message });
    }
    return send(500, { ok: false, code: 'DOSSIER_STORAGE_ERROR', error: 'Could not complete the company dossier operation' });
  } finally {
    res.removeListener('close', disconnect);
  }
}
