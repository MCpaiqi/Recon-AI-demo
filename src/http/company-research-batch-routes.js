import { parseBatchRequest } from '../company-research/batch-model.js';
import { createCompanyResearchBatch, getCompanyResearchBatch, previewCompanyResearchBatch,
  runCompanyResearchBatchItem, stopCompanyResearchBatch } from '../company-research/batch-service.js';
import { researchError } from '../company-research/source-company.js';

const base = '/api/company-research-batches';

export async function handleCompanyResearchBatchRoute(req, res, { readBody, sendJson, allowResearchAttempt, research }) {
  const [pathname] = req.url.split('?');
  const post = req.method === 'POST';
  const preview = post && pathname === base + '/preview';
  const create = post && pathname === base;
  const match = pathname.match(/^\/api\/company-research-batches\/([^/]+)(?:(\/stop)|\/items\/([^/]+)\/run)?$/);
  const [, batchId, stop, itemId] = match || [];
  const read = req.method === 'GET' && batchId && !stop && !itemId;
  if (!preview && !create && !read && !(post && (stop || itemId))) return false;

  const controller = new AbortController();
  const disconnect = () => { if (!res.writableEnded) controller.abort(); };
  res.once('close', disconnect);
  if (res.destroyed) disconnect();
  const send = (status, payload, headers = {}) => {
    if (!res.destroyed && !controller.signal.aborted) {
      sendJson(res, status, payload, { 'Cache-Control': 'no-store', ...headers }, req);
    }
    return true;
  };
  try {
    if (read) return send(200, { ok: true, batch: await getCompanyResearchBatch({ batchId }, research) });
    let body;
    try {
      body = parseBatchRequest(await readBody(req));
    } catch (error) {
      if (error.statusCode === 413) throw researchError(413, 'BATCH_BODY_TOO_LARGE', 'Request body too large');
      throw researchError(400, 'INVALID_BATCH_REQUEST', 'Expected a valid JSON batch request without refresh');
    }
    if (preview) return send(200, { ok: true, preview: await previewCompanyResearchBatch(body, research) });
    if (create) {
      const { created, batch } = await createCompanyResearchBatch(body, research);
      return send(created ? 201 : 200, { ok: true, batch });
    }
    if (stop) return send(200, { ok: true, batch: await stopCompanyResearchBatch({ batchId }, research) });
    const result = await runCompanyResearchBatchItem({ batchId, itemId, signal: controller.signal,
      allowAttempt: () => allowResearchAttempt(req) }, research);
    return send(200, { ok: true, ...result });
  } catch (error) {
    if (error.researchCode) {
      return send(error.statusCode, { ok: false, code: error.researchCode, error: error.message,
        ...(error.details && { details: error.details }) }, error.statusCode === 429 ? { 'Retry-After': '60' } : {});
    }
    if (error.statusCode === 404) return send(404, { ok: false, code: 'RUN_NOT_FOUND', error: 'Saved run not found' });
    return send(500, { ok: false, code: 'BATCH_STORAGE_ERROR', error: 'Could not complete the company research batch operation' });
  } finally {
    res.removeListener('close', disconnect);
  }
}
