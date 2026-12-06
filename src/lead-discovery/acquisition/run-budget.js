export const discoveryBudgetDefaults = Object.freeze({
  maxSearchCalls: 24,
  maxPageRequests: 40,
  pageConcurrency: 3,
  perHostConcurrency: 1,
  activeTimeoutMs: 180000
});

const countLimits = { search: 'maxSearchCalls', page: 'maxPageRequests' };

export function createRunBudget({ limits = {}, signal, clock = Date.now } = {}) {
  const effective = Object.freeze(Object.fromEntries(Object.entries(discoveryBudgetDefaults).map(([key, fallback]) => {
    const minimum = key.endsWith('Concurrency') ? 1 : 0;
    const value = limits[key];
    const maximum = key === 'activeTimeoutMs' ? 2147483647 : Number.MAX_SAFE_INTEGER;
    return [key, Number.isSafeInteger(value) && value >= minimum && value <= maximum ? value : fallback];
  })));
  const startedAt = clock();
  const deadlineAt = startedAt + effective.activeTimeoutMs;
  const controller = new AbortController();
  const used = { search: 0, page: 0 };
  const reasons = new Set();
  const stop = (reason) => {
    if (controller.signal.aborted) return;
    controller.abort(stopError(reason));
  };
  const cancel = () => stop('cancelled');
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  const expire = () => stop('deadline_exceeded');
  const remainingMs = () => Math.max(0, deadlineAt - clock());
  const timer = setTimeout(expire, Math.min(2147483647, remainingMs()));
  const stopReason = () => {
    if (!remainingMs()) expire();
    return controller.signal.aborted ? controller.signal.reason.code : null;
  };

  const checkRemaining = (kind) => {
    if (!Object.hasOwn(countLimits, kind)) throw new TypeError('Unknown discovery budget resource');
    return stopReason() || (used[kind] >= effective[countLimits[kind]] ? kind + '_budget_exhausted' : null);
  };

  return {
    limits: effective,
    signal: controller.signal,
    deadlineAt,
    context: { signal: controller.signal, deadlineAt, clock },
    now: clock,
    remainingMs,
    stopReason,
    noteStop(reason) { if (reason) reasons.add(reason); return reason; },
    checkRemaining,
    tryConsume(kind) {
      const reason = checkRemaining(kind);
      if (reason) reasons.add(reason);
      else used[kind] += 1;
      return reason;
    },
    snapshot() {
      return { limits: effective, used: { ...used }, startedAt: new Date(startedAt).toISOString(),
        deadlineAt: new Date(deadlineAt).toISOString(), reasons: [...reasons] };
    },
    dispose() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  };
}
import { stopError } from '../../providers/operation-context.js';
