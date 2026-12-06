import { createOperationContext, readAbortableResponse, waitForSignal } from '../../providers/operation-context.js';
import {
  buildTradeRequest, configState, describeDataset, digest, maxRecords,
  permits, requestTimeoutMs, subscriptionHeader
} from '../contract.js';
import { auditEnvelope, normalizeAvailability, normalizeRecord, parsePublicationNotes } from '../records.js';
import { isAuthorizedTradeOperation } from '../request-plan.js';
import { readTradeBody, requestTradeData, retryAfter, transportError } from '../transport.js';

const dataset = describeDataset();
const passedErrors = new Set(['security_blocked', 'invalid_response', 'response_too_large', 'unsupported_encoding']);
const statuses = new Map([[401, 'unauthorized'], [403, 'forbidden'], [429, 'rate_limited']]);

function resultFor(origin) {
  return {
    evidenceOrigin: origin, acquisitionStatus: 'not_run', recordVerification: 'not_run',
    availabilityVerification: 'not_run', partitionCoverage: 'unknown',
    transportAttempts: 0, reserved: false, httpStatus: null, coverage: null,
    statistics: [], provenance: null, retryAfter: null
  };
}

function httpFailure(status) {
  if (statuses.has(status)) return statuses.get(status);
  if (status >= 300 && status < 400) return 'redirect_blocked';
  return 'upstream_error';
}

function failed(error, context, operation) {
  if (operation.signal?.aborted) return 'cancelled';
  if (context?.signal.aborted) return 'timeout';
  if (passedErrors.has(error?.code)) return error.code;
  if (error instanceof SyntaxError) return 'invalid_response';
  return 'transport_error';
}

export class UnComtradeProvider {
  #apiKey;
  #transport;
  #evidenceOrigin;
  #availability = new WeakMap();
  #busy = false;
  #timeout;

  constructor({ apiKey = process.env.UN_COMTRADE_API_KEY ?? null, transport, timeoutMs = requestTimeoutMs } = {}) {
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > requestTimeoutMs ||
      (transport !== undefined && typeof transport !== 'function')) throw new TypeError('Invalid UN Comtrade transport configuration');
    this.#apiKey = apiKey;
    this.#transport = transport ?? requestTradeData;
    this.#evidenceOrigin = transport === undefined ? 'live' : 'fixture';
    this.#timeout = timeoutMs;
  }

  describeDataset() {
    return { ...describeDataset(), configuration: configState(this.#apiKey) };
  }

  fetchAvailability(query, operation) {
    return this.#execute('availability', query, operation);
  }

  fetchStatistics(query, operation) {
    return this.#execute('statistics', query, operation);
  }

  fetchPublicationMetadata(query, operation) {
    return this.#execute('metadata', query, operation);
  }

  async #execute(kind, query, operation = {}) {
    const result = resultFor(this.#evidenceOrigin);
    let request;
    try {
      request = buildTradeRequest(kind, query);
    } catch {
      return { ...result, acquisitionStatus: 'invalid_query' };
    }
    result.request = request;
    const configuration = configState(this.#apiKey);
    if (configuration !== 'configured_untested') return { ...result, acquisitionStatus: configuration };
    const live = this.#evidenceOrigin === 'live';
    if (operation?.authorized !== true || typeof operation.reserve !== 'function' || !permits(operation.usagePolicy, 'request') ||
        (live && !isAuthorizedTradeOperation(operation, this.#apiKey))) {
      return { ...result, acquisitionStatus: 'policy_blocked' };
    }
    if (live && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
      return { ...result, acquisitionStatus: 'security_blocked' };
    }
    if (this.#busy) return { ...result, acquisitionStatus: 'busy' };
    if (operation.signal?.aborted) return { ...result, acquisitionStatus: 'cancelled' };
    // A trusted internal operation can supply a lower overall deadline.
    if (operation.deadlineAt !== undefined &&
      (!Number.isFinite(operation.deadlineAt) || operation.deadlineAt <= Date.now())) {
      return { ...result, acquisitionStatus: 'timeout' };
    }
    this.#busy = true;
    const startedAt = Date.now();
    const context = createOperationContext(operation, this.#timeout, () => transportError('timeout'));
    let response;
    try {
      // Await the reservation itself even if the deadline expires. It may already be durable.
      try {
        result.reserved = await operation.reserve(request) === true;
      } catch {
        result.acquisitionStatus = 'reservation_failed';
      }
      if (result.reserved) {
        context.checkDeadline();
        result.transportAttempts = 1;
        response = await waitForSignal(context.signal, () => this.#transport({
          url: request.url, method: request.method, signal: context.signal,
          headers: { [subscriptionHeader]: this.#apiKey, Accept: 'application/json', 'Accept-Encoding': 'identity' }
        }), (late) => late?.destroy?.());
        context.checkDeadline();
        const status = response?.statusCode;
        result.httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
        result.retryAfter = retryAfter(response ?? {});
        if (result.httpStatus === 200) {
          const body = await readAbortableResponse(response, context.signal, () => readTradeBody(response));
          context.checkDeadline();
          if (body.includes(this.#apiKey)) throw transportError('security_blocked');
          this.#process(body, request, operation, result);
          context.checkDeadline();
        } else {
          result.acquisitionStatus = result.httpStatus ? httpFailure(result.httpStatus) : 'invalid_response';
        }
      } else if (result.acquisitionStatus !== 'reservation_failed') {
        result.acquisitionStatus = 'budget_or_sequence_blocked';
      }
    } catch (error) {
      // Discard parsed results if the operation expired during synchronous validation.
      Object.assign(result, { ...resultFor(this.#evidenceOrigin), request, reserved: result.reserved,
        httpStatus: result.httpStatus, transportAttempts: result.transportAttempts, retryAfter: result.retryAfter,
        acquisitionStatus: failed(error, context, operation) });
      delete result.rawResponse;
      delete result.release;
      delete result.availabilityEntries;
    } finally {
      response?.destroy?.();
      context.dispose();
      result.durationMs = Date.now() - startedAt;
      try {
        if (result.reserved && typeof operation.complete === 'function') await operation.complete(request, result);
      } catch {
        result.acquisitionStatus = 'receipt_failed';
        result.directSliceUsable = false;
      } finally {
        this.#busy = false;
      }
    }
    if (kind === 'availability') {
      const byCountry = this.#availability.get(operation) ?? new Map();
      byCountry.set(query.country + ':' + query.period, { release: result.release, availabilityVerification: result.availabilityVerification });
      this.#availability.set(operation, byCountry);
    }
    return result;
  }

  #process(body, request, operation, result) {
    const limit = Number(request.params.maxRecords ?? maxRecords);
    const parsed = auditEnvelope(body, limit);
    if (parsed.businessError) {
      result.acquisitionStatus = 'business_error';
      return;
    }
    const { data, partitionCoverage, ...coverage } = parsed;
    const responseSha256 = digest(body);
    const evidenceId = digest([this.#evidenceOrigin, request.queryHash, responseSha256]);
    const provenance = {
      datasetId: dataset.datasetId, publisher: dataset.publisher, originalPublisherRole: dataset.originalPublisherRole,
      originalReporterCode: request.query.reporterCode, originalPublisher: null,
      distributionProvider: dataset.distributionProvider, sourceUrl: request.url, queryHash: request.queryHash,
      responseSha256, evidenceId, retrievedAt: new Date().toISOString(), responseBytes: body.length,
      publicationDate: null
    };
    Object.assign(result, {
      acquisitionStatus: parsed.observedRows ? 'ok' : 'empty', partitionCoverage, coverage, provenance,
      emptyReason: parsed.observedRows ? null : 'unknown'
    });
    if (permits(operation.usagePolicy, 'rawResponseRetention')) result.rawResponse = body;
    if (request.kind === 'metadata') return;
    if (request.kind === 'availability') {
      const values = normalizeAvailability(data.slice(0, maxRecords), request, provenance, coverage);
      Object.assign(result, {
        release: values.release, availabilityEntries: values.entries,
        availabilityVerification: values.availabilityVerification
      });
      return;
    }
    const available = this.#availability.get(operation)?.get(request.query.country + ':' + request.query.period);
    result.availabilityVerification = available?.availabilityVerification ?? 'not_run';
    let notes = null;
    if (this.#evidenceOrigin === 'fixture' && operation.publicationNotes instanceof Uint8Array && available?.release) {
      try {
        notes = parsePublicationNotes(operation.publicationNotes, available);
      } catch {
        result.publicationNotesStatus = 'invalid_response';
      }
    }
    const records = data.slice(0, limit).map((row, index) =>
      normalizeRecord(row, index, request, provenance, available?.release, notes));
    result.statistics = records;
    result.publicationNotes = notes;
    const verified = records.filter((row) => row.verification === 'verified');
    const distinct = new Set(verified.map((row) => row.recordVersionId));
    result.recordVerification = records.length === 0 ? 'no_records' :
      verified.length === records.length ? 'verified' : verified.length ? 'partial' : 'unconfirmed';
    result.directSliceUsable = distinct.size === 1 && verified.length === records.length &&
      partitionCoverage !== 'partial' && coverage.anomalies.length === 0 && !coverage.boundReached;
  }
}
