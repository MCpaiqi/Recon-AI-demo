import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { JsonMarketReportRepository } from '../../src/market-research/json-report-repository.js';
import { collect, withMarketDirectory } from './fixtures.mjs';

test('repository requires its scope and rejects changed predecessors, preassigned IDs and corrupted evidence', () => withMarketDirectory(async (directory) => {
  const repo = new JsonMarketReportRepository({ directory, evidenceOrigin: 'fixture' });
  const draft = await collect();
  const scope = (work) => repo.withScope(draft.inputHash, work);
  await assert.rejects(repo.saveVersion(draft), /scope/);
  const first = await scope(() => repo.saveVersion(draft));
  await assert.rejects(scope(() => repo.saveVersion(draft)), /predecessor/);
  await assert.rejects(scope(() => repo.saveVersion(first)), /immutable/);
  const file = path.join(directory, 'fixture', draft.inputHash, first.id + '.json');
  const original = await fs.readFile(file);
  await fs.writeFile(file + '.tmp', 'incomplete file');
  assert.deepEqual(await repo.findLatest(draft.inputHash), first);
  const broken = JSON.parse(original);
  broken.summary.evidenceIds = ['ev_missing'];
  await fs.writeFile(file, JSON.stringify(broken));
  await assert.rejects(repo.getReport(first.id), /summary/);
  await assert.rejects(repo.findLatest(draft.inputHash), /summary/);
  const phantom = { ...first, version: 9, previousReportId: 'bdf12132-92cc-4aa0-ab90-5cb276262a45' };
  await fs.writeFile(file, JSON.stringify(phantom));
  await assert.rejects(repo.getReport(first.id), /version chain/);
  await fs.writeFile(file, original);
  assert.deepEqual(await repo.getReport(first.id), first);
}));

test('an actual link collision cannot replace a report ID or damage the previous version', () => withMarketDirectory(async (directory) => {
  const repo = new JsonMarketReportRepository({ directory, evidenceOrigin: 'fixture' });
  const draft = await collect();
  const first = await repo.withScope(draft.inputHash, () => repo.saveVersion(draft));
  const stored = path.join(directory, 'fixture', draft.inputHash, first.id + '.json');
  const bytes = await fs.readFile(stored);
  const link = fs.link;
  let collided;
  fs.link = async (temporary, destination) => {
    collided = destination;
    await fs.writeFile(destination, 'existing ID', { flag: 'wx' });
    return link(temporary, destination);
  };
  try {
    await assert.rejects(repo.withScope(draft.inputHash, () => repo.saveVersion({ ...draft, previousReportId: first.id })), { code: 'EEXIST' });
  } finally {
    fs.link = link;
  }
  assert.equal(await fs.readFile(collided, 'utf8'), 'existing ID');
  assert.deepEqual(await fs.readFile(stored), bytes);
  assert.equal((await fs.readdir(path.dirname(stored))).some((name) => name.endsWith('.tmp')), false);
  assert.deepEqual(await repo.getReport(first.id), first);
}));

test('an unusable report folder fails publication and publishes no result', () => withMarketDirectory(async (directory) => {
  const repo = new JsonMarketReportRepository({ directory, evidenceOrigin: 'fixture' });
  const draft = await collect();
  const scopePath = path.join(directory, 'fixture', draft.inputHash);
  await assert.rejects(repo.withScope(draft.inputHash, async () => {
    assert.equal(await repo.findLatest(draft.inputHash), null);
    await fs.mkdir(path.dirname(scopePath), { recursive: true });
    await fs.writeFile(scopePath, 'cannot publish here');
    return repo.saveVersion(draft);
  }));
  assert.equal(await fs.readFile(scopePath, 'utf8'), 'cannot publish here');
}));
