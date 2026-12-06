import { checkedCapability, httpFailureState, initialCapability } from './capability-state.js';
import { createOperationContext, isRunStop, upstreamStop } from './operation-context.js';

// Distinguish a JSON null explicitly accepted by the validator from a failed request.
const acceptedNull = Symbol('accepted JSON null');

export class OpenAIJsonProvider {
  honorsDiscoverySignal = true;

  constructor({ apiKey, baseUrl = 'https://api.openai.com', model = 'gpt-5.5', reasoningEffort = 'xhigh' } = {}) {
    this.apiKey = apiKey || '';
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.model = model;
    this.reasoningEffort = reasoningEffort;
    this.status = { state: this.apiKey ? 'configured' : 'disabled', protocol: null, ...initialCapability(this.apiKey) };
  }

  async generateJson(request, options = {}, context = options) {
    if (!this.apiKey || stopModelWork(context)) return null;
    const instruction = buildInstruction(request);
    const system = request.system || 'You are Recon AI. Return valid JSON only, without markdown or text outside the JSON value.';
    const accepts = request.accepts || ((result) => isTaskResult(request, result));
    const { validateCandidate, candidateRejectionCodes } = request;
    const classify = typeof validateCandidate === 'function'
      ? (candidate) => candidateRejectionCode(candidate, validateCandidate, candidateRejectionCodes) : null;
    const responsesResult = await this.request('responses', this.apiUrl('responses'), {
      model: this.model,
      input: [{ role: 'system', content: system }, { role: 'user', content: instruction.prompt }],
      reasoning: { effort: this.reasoningEffort },
      max_output_tokens: instruction.maxOutputTokens
    }, accepts, context, classify);
    if (responsesResult === acceptedNull) return null;
    if (responsesResult !== null || stopModelWork(context)) return responsesResult;
    const chatResult = await this.request('chat_completions', this.apiUrl('chat/completions'), {
      model: this.model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: instruction.prompt }]
    }, accepts, context, classify);
    return chatResult === acceptedNull ? null : chatResult;
  }

  apiUrl(route) {
    return `${this.baseUrl}${this.baseUrl.endsWith('/v1') ? '' : '/v1'}/${route}`;
  }

  async request(protocol, endpoint, payload, accepts, context, classify) {
    if (stopModelWork(context)) return null;
    const active = createOperationContext(context, 60000);
    let response;
    let attempt;
    let started;
    let outcome = { status: 'failed', reason: 'model_connection_error' };
    let validation = classify && { json: 'not_run', business: 'not_run', rejectionCode: null };
    const now = context?.clock || Date.now;
    try {
      const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` };
      let serialized;
      if (context?.beforeModelRequest) {
        active.checkDeadline();
        try {
          const url = new URL(endpoint);
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new TypeError('Invalid model URL');
          new Headers(headers);
          serialized = JSON.stringify(payload);
        } catch {
          this.status = { state: 'error', protocol, ...checkedCapability('error') };
          context.onModelConfigurationError?.();
          return null;
        }
        active.checkDeadline();
        attempt = context.beforeModelRequest({ protocol });
        if (!attempt) return null;
        started = now();
      }
      response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: serialized ?? JSON.stringify(payload),
        signal: active.signal,
        ...(attempt ? { redirect: 'manual' } : {})
      });
      active.checkDeadline();
      if (!response.ok) {
        outcome.reason = 'model_http_error';
        this.status = { state: 'error', protocol, ...checkedCapability(httpFailureState(response.status), response.status) };
        active.abort();
        return null;
      }
      const body = await response.json().catch((error) => {
        if (error instanceof SyntaxError) return null;
        throw error;
      });
      active.checkDeadline();
      if (body?.error) {
        outcome.reason = 'model_business_error';
        const rateLimited = ['rate_limit_exceeded', 'insufficient_quota'].includes(body.error.code || body.error.type);
        this.status = { state: 'error', protocol, ...checkedCapability(rateLimited ? 'rate_limited' : 'error', response.status) };
        return null;
      }
      if (['failed', 'incomplete', 'in_progress', 'queued', 'cancelled'].includes(body?.status)
        || ['length', 'content_filter', 'tool_calls', 'function_call'].includes(body?.choices?.[0]?.finish_reason)) {
        outcome.reason = 'model_incomplete_response';
        this.status = { state: 'error', protocol, ...checkedCapability('error', response.status) };
        return null;
      }
      const strict = Boolean(classify);
      const parsed = parseModelJson(extractModelText(body, strict), strict);
      let result = null;
      if (classify) {
        const json = parsed === undefined ? 'invalid' : 'parsed';
        const rejectionCode = json === 'parsed' ? classify(parsed) : null;
        if (attempt) active.checkDeadline();
        let business = 'not_run';
        if (json === 'parsed') business = rejectionCode === null ? 'accepted' : 'rejected';
        validation = { json, business, rejectionCode };
        outcome.reason = json === 'parsed' ? 'model_candidate_rejected' : 'model_invalid_json';
        if (business === 'accepted') result = parsed === null ? acceptedNull : parsed;
      } else {
        const candidate = parsed && typeof parsed === 'object' && !parsed.error;
        outcome.reason = candidate ? 'model_candidate_rejected' : 'model_invalid_json';
        if (candidate && accepts(parsed)) result = parsed;
        if (attempt) active.checkDeadline();
      }
      const succeeded = result !== null;
      if (succeeded) outcome = { status: 'succeeded', reason: null };
      const failureState = validation?.business === 'rejected' ? 'candidate_rejected' : 'invalid_json';
      this.status = {
        state: succeeded ? 'ready' : failureState,
        protocol,
        ...checkedCapability(succeeded ? 'ready' : 'error', response.status)
      };
      return result;
    } catch (error) {
      const cause = active.signal.aborted ? active.signal.reason : error;
      if (isRunStop(cause)) context?.onRunStop?.(cause);
      const timedOut = cause?.name === 'TimeoutError';
      if (isRunStop(cause)) outcome = { status: 'cancelled', reason: cause.code };
      else if (timedOut) outcome.reason = 'model_request_timeout';
      const state = response && !response.ok ? httpFailureState(response.status) : timedOut ? 'timeout' : 'error';
      this.status = { state: timedOut ? 'timeout' : 'unreachable', protocol, ...checkedCapability(state, response?.status) };
      return null;
    } finally {
      active.dispose();
      if (attempt) {
        const end = now();
        context.afterModelRequest?.({ attemptId: attempt.attemptId, protocol, ...outcome,
          ...(validation ? { validation } : {}),
          httpStatus: response?.status ?? null, startedAt: new Date(started).toISOString(),
          completedAt: new Date(end).toISOString(), durationMs: Math.max(0, end - started) });
      }
    }
  }
}

function candidateRejectionCode(candidate, validateCandidate, allowedCodes) {
  try {
    const code = validateCandidate(candidate);
    if (code === null || (typeof code === 'string' && Array.isArray(allowedCodes) && allowedCodes.includes(code))) return code;
  } catch { /* Validator failures use the same fixed rejection as unknown codes. */ }
  return 'INVALID_OUTPUT_SHAPE';
}

function stopModelWork(context) {
  const reason = upstreamStop(context);
  if (isRunStop(reason)) context?.onRunStop?.(reason);
  return reason;
}

function isTaskResult({ task, input }, result) {
  if (task === 'product_concept') {
    return hasText(result.category) || ['material', 'application', 'specifications', 'synonyms'].some((field) => hasTerms(result[field]));
  }
  if (task === 'product_vocabulary') {
    return (input?.languages || []).some((language) => hasTerms(result[language]));
  }
  if (task === 'global_hs_candidates') {
    const candidates = Array.isArray(result) ? result : result.candidates;
    return Array.isArray(candidates) && (!candidates.length || candidates.some((candidate) =>
      String(candidate?.code || '').replace(/\D/g, '').slice(0, 10).length === 6 && hasText(candidate?.reason)));
  }
  return Object.keys(result).length > 0;
}

function hasText(value) {
  return typeof value === 'string' && Boolean(value.trim());
}

function hasTerms(value) {
  return Array.isArray(value) && value.some(hasText);
}

function buildInstruction({ task, input, prompt, maxOutputTokens }) {
  if (prompt) return { prompt, maxOutputTokens: maxOutputTokens || 1800 };
  const builder = taskPrompts[task];
  if (!builder) throw new Error(`Unsupported AI task: ${task}`);
  return builder(input || {});
}

const taskPrompts = {
  product_concept(input) {
    return {
      maxOutputTokens: 1200,
      prompt: `Normalize the product into a ProductConcept. Return a JSON object with category, material, application, specifications and synonyms. Do not classify a tariff code in this step. Preserve uncertainty and do not invent specifications. Input: ${JSON.stringify(input)}`
    };
  },
  product_vocabulary(input) {
    return {
      maxOutputTokens: 1800,
      prompt: `Create local B2B product vocabulary for the supplied product concept and country. Return one JSON array for every requested language code in languages. Include official product names, industry terms, common local names and practical B2B search variants; do not merely translate word-for-word. Main supported languages are English (en), Arabic (ar), Spanish (es) and Vietnamese (vi). Do not include buyer-role terms in the product arrays. Input: ${JSON.stringify(input)}`
    };
  },
  global_hs_candidates(input) {
    return {
      maxOutputTokens: 1600,
      prompt: `Return 1-3 international HS6 candidates as a JSON array. Every item must contain code, description, confidence (0-1), reason and source. Codes must be exactly six digits. Treat user-supplied codes as unverified evidence. Explain material/function uncertainty and never claim final customs certainty. Country-specific tariff extensions are forbidden in this step. Input: ${JSON.stringify(input)}`
    };
  },
  legacy_keyword_plan(input) {
    return {
      maxOutputTokens: 1600,
      prompt: `你是外贸商品关键词与海关归类 agent。返回严格 JSON 对象，字段为 productName,primaryKeywords,longTailKeywords,buyerIntentKeywords,hsCodes,rationale。关键词使用自然英语；HS 编码只能作为需复核的候选。输入：${JSON.stringify(input)}`
    };
  },
  legacy_prospect(input) {
    const count = Math.max(10, Math.min(30, Number(input.resultCount) || 20));
    return {
      maxOutputTokens: Math.max(5200, count * 280),
      prompt: `你是跨境 B2B 潜客候选整理 agent。返回恰好 ${count} 项严格 JSON 数组，字段为 name,type,market,website,fitScore,signal,reason,nextAction,channel,color,contactStatus。只允许真实且可核验的企业和官方网站；无法确认时为 null，不得编造联系方式。输入：${JSON.stringify(input)}`
    };
  },
  legacy_prospect_details(input) {
    return {
      maxOutputTokens: 1600,
      prompt: `核验企业公开资料并返回严格 JSON：name,website,linkedin,whatsapp,email,country,headquarters,description,contactStatus,sourceNotes。不得推测邮箱或私人联系方式。输入：${JSON.stringify(input)}`
    };
  },
  legacy_research(input) {
    return {
      maxOutputTokens: 1600,
      prompt: `生成结构化市场机会简报，返回严格 JSON：title,meta,verdict,score,summary,signals,opportunities,risks,sources。输入：${JSON.stringify(input)}`
    };
  }
};

function extractModelText(data, stringChunksOnly) {
  if (typeof data?.output_text === 'string') return data.output_text.trim();
  if (Array.isArray(data?.output)) {
    const text = data.output.flatMap((item) => item?.content || []).map((item) => item?.text || item?.value || '')
      .filter((chunk) => chunk && (!stringChunksOnly || typeof chunk === 'string')).join('\n');
    if (text) return text.trim();
  }
  const legacyText = data?.choices?.[0]?.message?.content;
  return typeof legacyText === 'string' ? legacyText.trim() : '';
}

function parseModelJson(raw, strict = false) {
  if (!raw) return undefined;
  const cleaned = strict ? raw : raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try { return JSON.parse(cleaned); } catch { /* Legacy callers recover JSON from some gateway wrappers. */ }
  if (strict) return undefined;
  const starts = ['{', '['].map((mark) => cleaned.indexOf(mark)).filter((index) => index >= 0);
  const start = Math.min(...starts);
  const end = Math.max(cleaned.lastIndexOf('}'), cleaned.lastIndexOf(']'));
  if (!Number.isFinite(start) || end <= start) return undefined;
  try { return JSON.parse(cleaned.slice(start, end + 1)); } catch { return undefined; }
}

