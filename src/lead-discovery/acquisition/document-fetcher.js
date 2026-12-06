import { documentKey } from './search-runner.js';
import { waitForSignal } from '../../providers/operation-context.js';

export function shareDocumentFetches(fetcher, budget, pageScheduler) {
  const fetched = new Map();
  const pageHops = new Map();
  const options = { ...budget.context, budget, pageScheduler, pageHops };
  return { async fetch(url) {
    const key = documentKey(url);
    if (!key) throw new Error('Company page URL is invalid');
    if (!fetched.has(key)) {
      const acquire = () => fetcher.fetch(url, options);
      const pageRequest = fetcher.managesPageRequests ? acquire()
        : pageScheduler.run(new URL(key), () => waitForSignal(budget.signal, acquire));
      fetched.set(key, Promise.resolve(pageRequest).then((page) => {
        const observed = page && !Object.hasOwn(page, 'retrievedAt') ? { ...page, retrievedAt: new Date().toISOString() } : page;
        const finalKey = documentKey(page?.url);
        if (finalKey && page.status >= 200 && page.status < 300 && !fetched.has(finalKey)) {
          fetched.set(finalKey, Promise.resolve(observed));
        }
        return observed;
      }));
    }
    return fetched.get(key);
  } };
}
