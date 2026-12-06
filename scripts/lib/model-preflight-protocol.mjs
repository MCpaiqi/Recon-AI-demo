import { request as httpRequest, validateHeaderValue } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { OpenAIJsonProvider } from '../../src/providers/openai-json-provider.js';
import { createOperationContext, waitForSignal } from '../../src/providers/operation-context.js';

export const modelProbeSpec = Object.freeze({
  protocols: Object.freeze(['responses', 'chat_completions']),
  requestTimeoutMs: 20_000,
  totalTimeoutMs: 40_000,
  maxResponseBytes: 65_536,
  maxOutputTokens: 512,
  instruction: 'Return only the JSON object {"ok":true}.'
});

export const modelProbeResultReasons = Object.freeze({
  verified: Object.freeze([null]),
  endpoint_gone: Object.freeze(['model_endpoint_gone']),
  auth_or_quota_error: Object.freeze(['model_auth_or_quota_error']),
  transport_error: Object.freeze(['model_connection_error']),
  timeout: Object.freeze(['model_request_timeout']),
  request_incompatible: Object.freeze(['model_request_incompatible']),
  incomplete_response: Object.freeze(['model_incomplete_response', 'model_output_budget_exhausted', 'model_length_limit']),
  invalid_json: Object.freeze(['model_invalid_json']),
  invalid_protocol: Object.freeze(['model_invalid_protocol']),
  business_error: Object.freeze(['model_business_error']),
  unconfirmed: Object.freeze(['model_attempt_cancelled', 'model_response_unconfirmed']),
  redirect_blocked: Object.freeze(['model_redirect_blocked']),
  http_error: Object.freeze(['model_http_error']),
  response_too_large: Object.freeze(['model_response_too_large']),
  invalid_configuration: Object.freeze(['model_invalid_configuration'])
});

const unconfirmedResponse = 'model_response_unconfirmed';
const beforeConnectionErrors = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'ERR_SSL_WRONG_VERSION_NUMBER', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'
]);
const oversizedBody = Symbol('oversized body');
const invalidEncoding = Symbol('invalid encoding');
const probeJson = /^[ \t\r\n]*\{[ \t\r\n]*"ok"[ \t\r\n]*:[ \t\r\n]*true[ \t\r\n]*\}[ \t\r\n]*$/;

export function modelProbePayload(protocol, { model, reasoningEffort }) {
  const messages = [{ role: 'user', content: modelProbeSpec.instruction }];
  return protocol === 'responses' ? {
    model,
    input: messages,
    reasoning: { effort: reasoningEffort },
    max_output_tokens: modelProbeSpec.maxOutputTokens
  } : {
    model,
    messages,
    max_completion_tokens: modelProbeSpec.maxOutputTokens
  };
}

function buildRequest(protocol, config) {
  if (!modelProbeSpec.protocols.includes(protocol) || !config?.apiKey || !config.baseUrl || !config.model
    || (protocol === 'responses' && !config.reasoningEffort)) throw new TypeError();
  const provider = new OpenAIJsonProvider(config);
  const responses = protocol === 'responses';
  const url = new URL(provider.apiUrl(responses ? 'responses' : 'chat/completions'));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new TypeError();
  }
  const body = JSON.stringify(modelProbePayload(protocol, provider));
  const headers = {
    Authorization: 'Bearer ' + provider.apiKey,
    'Content-Type': 'application/json',
    'Content-Length': String(Buffer.byteLength(body)),
    'Accept-Encoding': 'identity'
  };
  validateHeaderValue('Authorization', headers.Authorization);
  return { url, body, headers };
}

// A fresh native HTTP request sends one POST without following redirects, retrying
// socket errors, pooling connections or automatically decompressing its response.
function requestOnce(url, { method, headers, body, signal }) {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = request(url, { method, headers, signal, agent: false }, (incoming) => {
      // The request can be cancelled before the caller attaches its body reader.
      incoming.on('error', () => {});
      resolve({
        status: incoming.statusCode,
        headers: { get: (name) => incoming.headers[name] ?? null },
        body: incoming
      });
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

function discardResponse(response) {
  const body = response?.body;
  if (body?.destroy) body.destroy();
  else if (body?.cancel && !body.locked) void body.cancel().catch(() => {});
}

function failureStatus(status) {
  if (status >= 300 && status < 400) return 'redirect_blocked';
  if (status === 410) return 'endpoint_gone';
  if ([401, 402, 403, 429].includes(status)) return 'auth_or_quota_error';
  if ([400, 422].includes(status)) return 'request_incompatible';
  return 'http_error';
}

async function readSuccessBody(response, active) {
  if (Number(response.headers?.get('content-length')) > modelProbeSpec.maxResponseBytes) throw oversizedBody;
  const body = response.body;
  if (!body) return '';
  const webReader = body.getReader?.();
  const incoming = webReader ? null : body[Symbol.asyncIterator]();
  const read = webReader ? () => webReader.read() : () => incoming.next();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await waitForSignal(active.signal, read);
      active.checkDeadline();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > modelProbeSpec.maxResponseBytes) throw oversizedBody;
      chunks.push(value);
    }
  } finally {
    webReader?.releaseLock();
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks, bytes));
  } catch {
    throw invalidEncoding;
  }
}

function responseText(body) {
  if (body.object !== 'response' || typeof body.status !== 'string') {
    return { status: 'invalid_protocol' };
  }
  if (body.status === 'incomplete' && body.incomplete_details?.reason === 'max_output_tokens') {
    return { status: 'incomplete_response', reason: 'model_output_budget_exhausted' };
  }
  if (body.status !== 'completed' || body.incomplete_details != null) return { status: 'incomplete_response' };
  if (!Array.isArray(body.output) || !body.output.every((item) => ['reasoning', 'message'].includes(item?.type))) {
    return { status: 'invalid_protocol' };
  }
  const messages = body.output.filter((item) => item.type === 'message');
  if (messages.length !== 1) return { status: 'invalid_protocol' };
  const [message] = messages;
  if (message.status !== 'completed' || body.output.some((item) =>
    item.type === 'reasoning' && item.status != null && item.status !== 'completed')) return { status: 'incomplete_response' };
  if (message.role !== 'assistant' || !Array.isArray(message.content)) return { status: 'invalid_protocol' };
  if (message.content.some((part) => part?.type === 'refusal')) return { status: 'incomplete_response' };
  const [part] = message.content;
  if (message.content.length !== 1 || part?.type !== 'output_text' || typeof part.text !== 'string') {
    return { status: 'invalid_protocol' };
  }
  return { text: part.text };
}

function chatText(body) {
  if (body.object !== 'chat.completion' || !Array.isArray(body.choices)
    || body.choices.length !== 1 || !body.choices[0]) return { status: 'invalid_protocol' };
  const [{ finish_reason: finishReason, index, message }] = body.choices;
  if (finishReason === 'length') return { status: 'incomplete_response', reason: 'model_length_limit' };
  if (finishReason !== 'stop' || message?.refusal != null || message?.function_call != null
    || (message?.tool_calls != null && (!Array.isArray(message.tool_calls) || message.tool_calls.length))) {
    return { status: 'incomplete_response' };
  }
  if (index !== 0 || message?.role !== 'assistant' || typeof message.content !== 'string') {
    return { status: 'invalid_protocol' };
  }
  return { text: message.content };
}

function successfulHttpResult(raw, protocol) {
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return { status: 'invalid_json' };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 'invalid_protocol' };
  if (body.error != null) return { status: 'business_error' };
  const { text, status, reason } = protocol === 'responses' ? responseText(body) : chatText(body);
  if (status) return { status, reason };
  // Matching the whole one-field JSON grammar also rejects duplicate field names.
  return { status: probeJson.test(text) ? 'verified' : 'invalid_json' };
}

export async function probeModelProtocol({
  protocol, config, timeoutMs = modelProbeSpec.requestTimeoutMs, signal, transport = requestOnce
}) {
  const clock = () => performance.now();
  const startedAt = clock();
  let httpStatus = null;
  const result = (status, reason = modelProbeResultReasons[status][0]) =>
    ({ status, httpStatus, reason, durationMs: Math.trunc(clock() - startedAt) });
  let request;
  try {
    if (!Number.isFinite(timeoutMs)) throw new TypeError();
    request = buildRequest(protocol, config);
  } catch {
    return result('invalid_configuration');
  }

  const requestTimeout = Symbol('request timeout');
  const active = createOperationContext({ signal, clock },
    Math.min(timeoutMs, modelProbeSpec.requestTimeoutMs), () => requestTimeout);
  let response;
  try {
    active.checkDeadline();
    response = await waitForSignal(active.signal, () => transport(request.url, {
      method: 'POST', headers: request.headers, body: request.body, signal: active.signal, redirect: 'manual'
    }), discardResponse);
    if (Number.isInteger(response?.status) && response.status >= 100 && response.status <= 599) {
      httpStatus = response.status;
    }
    active.checkDeadline();
    if (httpStatus === null) return result('unconfirmed', unconfirmedResponse);
    if (httpStatus < 200 || httpStatus >= 300) return result(failureStatus(httpStatus));
    const raw = await readSuccessBody(response, active);
    const { status, reason } = successfulHttpResult(raw, protocol);
    active.checkDeadline();
    return result(status, reason);
  } catch (error) {
    if (active.signal.aborted) {
      if (active.signal.reason === requestTimeout) return result('timeout');
      return result('unconfirmed', 'model_attempt_cancelled');
    }
    if (error === oversizedBody) return result('response_too_large');
    if (error === invalidEncoding) return result('invalid_json');
    if (httpStatus === null && beforeConnectionErrors.has(error?.cause?.code ?? error?.code)) {
      return result('transport_error');
    }
    return result('unconfirmed', unconfirmedResponse);
  } finally {
    active.dispose();
    discardResponse(response);
  }
}
