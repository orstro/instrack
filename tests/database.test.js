import test from 'node:test';
import assert from 'node:assert/strict';
import { installFakeIndexedDB } from './fake-indexeddb.js';

installFakeIndexedDB();
const db = await import('../database.js');
const { compareScans } = await import('../comparison.js');

const resultFor = (followers, following) => ({
  username: 'example',
  displayName: 'Example Account',
  profilePictureUrl: 'https://example.com/a.jpg',
  followers,
  following,
  mediaCount: 12,
  source: 'business-discovery',
  unavailable: { following: 'Not exposed by the API.' },
  retrievedAt: '2026-11-29T10:00:00.000Z',
});

test('saving scans keeps history across reads and computes real deltas', async () => {
  await db.clearHistory();
  const first = await db.saveScan(resultFor(12439, 842));
  const second = await db.saveScan(resultFor(12451, 839));

  const scans = await db.getScansForAccount('example');
  assert.equal(scans.length, 2);
  assert.equal(scans[0].id, first.id);
  assert.equal(scans[1].id, second.id);

  const comparison = compareScans(scans[0], scans[1]);
  assert.equal(comparison.followers.delta, 12);
  assert.equal(comparison.following.delta, -3);

  const account = await db.getAccount('example');
  assert.equal(account.username, 'example');
  assert.equal(account.lastScanId, second.id);
  assert.equal(account.firstScannedAt, first.scannedAt);
});

test('accounts and all scans are listed newest first', async () => {
  const accounts = await db.getAccounts();
  const all = await db.getAllScans();
  assert.equal(accounts.length, 1);
  assert.equal(all.length, 2);
  assert.ok(all[0].scannedAt >= all[1].scannedAt);
  assert.equal((await db.getLatestScan('example')).id, all[0].id);
});

test('deleting one account removes its scans but keeps others', async () => {
  await db.saveScan({ ...resultFor(500, 10), username: 'other' });
  await db.deleteAccount('other');

  assert.equal(await db.getAccount('other'), null);
  assert.equal((await db.getScansForAccount('other')).length, 0);
  assert.equal((await db.getScansForAccount('example')).length, 2);
});

test('clear history removes every account and scan', async () => {
  await db.clearHistory();
  assert.equal((await db.getAccounts()).length, 0);
  assert.equal((await db.getAllScans()).length, 0);
});

test('manually entered counts are saved with their real source', async () => {
  await db.saveScan({ username: 'manualuser', followers: 500, following: null, source: 'manual' });
  const latest = await db.getLatestScan('manualuser');
  assert.equal(latest.source, 'manual');
  assert.equal(latest.followers, 500);
  assert.equal(latest.following, null);
});
