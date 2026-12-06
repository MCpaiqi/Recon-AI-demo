export function stopError(code) {
  return Object.assign(new Error(code), { code, name: code === 'deadline_exceeded' ? 'TimeoutError' : 'AbortError' });
}

export function upstreamStop({ signal, deadlineAt, clock = Date.now } = {}) {
  if (signal?.aborted) return signal.reason;
  if (deadlineAt != null && deadlineAt <= clock()) return stopError('deadline_exceeded');
  return null;
}

export function isRunStop(error) {
  return ['deadline_exceeded', 'cancelled'].includes(error?.code);
}

export function createOperationContext(context = {}, timeoutMs, timeoutError = () => Object.assign(
  new Error('Provider request timed out'), { name: 'TimeoutError' }
)) {
  const { signal, deadlineAt, clock = Date.now } = context;
  const controller = new AbortController();
  const forward = () => controller.abort(signal.reason);
  const startedAt = clock();
  const providerDeadline = startedAt + timeoutMs;
  const runDeadline = deadlineAt ?? Infinity;
  const effectiveDeadline = Math.min(providerDeadline, runDeadline);
  const timeout = Math.max(0, effectiveDeadline - startedAt);
  const expire = () => controller.abort(runDeadline <= providerDeadline ? stopError('deadline_exceeded') : timeoutError());
  let timer;
  if (signal?.aborted) forward();
  else if (timeout <= 0) expire();
  else {
    signal?.addEventListener('abort', forward, { once: true });
    timer = setTimeout(expire, timeout);
  }
  return { signal: controller.signal, timeoutMs: timeout,
    abort() { controller.abort(); },
    checkDeadline() {
      // A promise can finish after the deadline before the timer gets an event-loop turn.
      if (!controller.signal.aborted && clock() >= effectiveDeadline) expire();
      if (controller.signal.aborted) throw controller.signal.reason;
    },
    dispose() { clearTimeout(timer); signal?.removeEventListener('abort', forward); } };
}

export function waitForSignal(signal, action, onLateResult) {
  if (!signal) return Promise.resolve().then(action);
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    let operation;
    try { operation = action(); }
    catch (error) {
      signal.removeEventListener('abort', abort);
      reject(error);
      return;
    }
    Promise.resolve(operation).then((value) => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) {
        onLateResult?.(value);
        reject(signal.reason);
      } else resolve(value);
    }, (error) => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
  });
}

export async function readAbortableResponse(response, signal, read) {
  const destroy = () => response.destroy?.();
  signal.addEventListener('abort', destroy, { once: true });
  if (signal.aborted) destroy();
  try {
    return await waitForSignal(signal, read);
  } finally {
    signal.removeEventListener('abort', destroy);
  }
}
