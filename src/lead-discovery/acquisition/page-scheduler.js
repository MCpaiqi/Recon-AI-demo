import { stopError } from '../../providers/operation-context.js';

export function createPageScheduler(budget, { trackTransport = false } = {}) {
  const pending = [];
  const hosts = new Map();
  const executions = [];
  let active = 0;
  let peak = 0;
  let perHostPeak = 0;

  function skipped(job, reason) {
    executions.push({ ...job.base, status: 'skipped', reason, httpStatus: null,
      startedAt: null, completedAt: null, durationMs: null });
    job.reject(Object.assign(stopError(reason), { skipped: true }));
  }

  function drain() {
    const stopped = budget.stopReason();
    if (stopped) {
      for (const job of pending.splice(0)) skipped(job, budget.noteStop(stopped));
      return;
    }
    while (active < budget.limits.pageConcurrency) {
      const index = pending.findIndex(({ base }) => (hosts.get(base.host) || 0) < budget.limits.perHostConcurrency);
      if (index < 0) return;
      const [job] = pending.splice(index, 1);
      const reason = trackTransport ? budget.checkRemaining('page') : budget.tryConsume('page');
      if (reason) {
        skipped(job, budget.noteStop(reason));
        continue;
      }
      const { host } = job.base;
      const hostActive = (hosts.get(host) || 0) + 1;
      hosts.set(host, hostActive);
      active += 1;
      peak = Math.max(peak, active);
      perHostPeak = Math.max(perHostPeak, hostActive);
      const started = budget.now();
      const execution = { ...job.base, startedAt: new Date(started).toISOString() };
      executions.push(execution);
      const finish = (status, httpStatus, reason) => {
        const ended = budget.now();
        Object.assign(execution, { status, httpStatus: httpStatus ?? null, reason,
          completedAt: new Date(ended).toISOString(), durationMs: Math.max(0, ended - started) });
        active -= 1;
        if (hosts.get(host) === 1) hosts.delete(host);
        else hosts.set(host, hosts.get(host) - 1);
        drain();
      };
      const beforeTransport = trackTransport ? () => {
        const reason = budget.tryConsume('page');
        if (reason) throw Object.assign(stopError(reason), { skipped: true });
        execution.transportStarted = true;
      } : undefined;
      if (trackTransport) execution.transportStarted = false;
      runPage(job.action, beforeTransport).then((result) => {
        const status = result?.status;
        const unsuccessful = status != null && (status < 200 || status >= 300) && !result?.redirect;
        finish(unsuccessful ? 'failed' : 'succeeded', status, unsuccessful ? 'page_http_error' : null);
        job.resolve(result);
      }, (error) => {
        const reason = budget.stopReason();
        finish(error?.skipped ? 'skipped' : 'failed', error?.status, budget.noteStop(reason) || (error?.skipped ? error.code : 'page_fetch_error'));
        job.reject(error);
      });
    }
  }

  budget.signal.addEventListener('abort', drain, { once: true });
  return {
    run(url, action) {
      const host = url.hostname.toLowerCase().replace(/\.$/, '');
      const base = { host, url: url.origin + url.pathname, attempt: executions.length + pending.length + 1 };
      return new Promise((resolve, reject) => {
        pending.push({ base, action, resolve, reject });
        drain();
      });
    },
    snapshot() { return { pageExecutions: executions.map((execution) => ({ ...execution })), pageConcurrencyPeak: peak, perHostConcurrencyPeak: perHostPeak }; },
    dispose() { budget.signal.removeEventListener('abort', drain); }
  };
}

async function runPage(action, beforeTransport) {
  return action(beforeTransport);
}
