import { prepareInternalTradeArchive } from '../src/market-statistics/trade-report-archive.js';

try {
  const [directory] = process.argv.slice(2);
  if (process.argv.length !== 3) throw new Error('Expected one local archive directory');
  console.log(JSON.stringify(await prepareInternalTradeArchive(directory)));
} catch {
  console.error('H1 trade preparation failed. Check the local archive root and frozen evidence.');
  process.exitCode = 1;
}
