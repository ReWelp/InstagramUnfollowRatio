import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

const { getRatioCacheEntry, setRatioCacheEntry, bulkSetRatioCacheEntries, pruneRatioCache, getRatioCacheSize } =
  await import('../src/utils/ratio-cache.ts');

const H = 60 * 60 * 1000;
const realNow = Date.now;
let now = 1_700_000_000_000;
beforeEach(() => { store.clear(); now = 1_700_000_000_000; Date.now = () => now; });
afterEach(() => { Date.now = realNow; });

test('fresh entry is returned', () => {
  setRatioCacheEntry('1', { follower_count: 10, following_count: 5 });
  now += 1 * H;
  assert.equal(getRatioCacheEntry('1')?.follower_count, 10);
});

test('entry valid exactly at 4h, expired just after', () => {
  setRatioCacheEntry('1', { follower_count: 10, following_count: 5 });
  now += 4 * H;
  assert.notEqual(getRatioCacheEntry('1'), null);
  now += 1;
  assert.equal(getRatioCacheEntry('1'), null);
});

test('missing / corrupt storage yields null', () => {
  assert.equal(getRatioCacheEntry('nope'), null);
  store.set('iu_ratio_cache', '{not json');
  assert.equal(getRatioCacheEntry('1'), null);
});

test('prune removes only expired entries; size counts unexpired', () => {
  setRatioCacheEntry('old', { follower_count: 1, following_count: 1 });
  now += 5 * H;
  bulkSetRatioCacheEntries([{ userId: 'new', follower_count: 2, following_count: 2 }]);
  assert.equal(getRatioCacheSize(), 1);
  pruneRatioCache();
  assert.equal(Object.keys(JSON.parse(store.get('iu_ratio_cache')!)).join(), 'new');
});
