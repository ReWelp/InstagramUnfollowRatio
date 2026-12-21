import { test } from 'node:test';
import assert from 'node:assert/strict';
// Target: pure, import-free module exposing
//   computeNonFollowers<T extends { id: string | number }>(
//     followers: ReadonlyArray<{ id: string | number }>, following: ReadonlyArray<T>): T[]
import { computeNonFollowers } from '../src/utils/follow-back.ts';

const u = (id: string | number, username = 'u' + id) => ({ id, username });
const ids = (l: ReadonlyArray<{ id: string | number }>) => l.map(x => String(x.id));

test('returns exactly following minus followers by id', () => {
  const F = [u('1'), u('2'), u('3')];
  const G = [u('2'), u('3'), u('4'), u('5')];
  assert.deepEqual(ids(computeNonFollowers(F, G)), ['4', '5']);
});

test('empty followers => everyone is a non-follower; empty following => none', () => {
  assert.deepEqual(ids(computeNonFollowers([], [u('1'), u('2')])), ['1', '2']);
  assert.deepEqual(computeNonFollowers([u('1')], []), []);
});

test('string vs number ids match', () => {
  assert.deepEqual(ids(computeNonFollowers([u(10)], [u('10'), u('11')])), ['11']);
  assert.deepEqual(ids(computeNonFollowers([u('10')], [u(10), u(11)])), ['11']);
});

test('username case/changes never affect matching (id only)', () => {
  const F = [u('1', 'Alice')];
  const G = [u('1', 'alice'), u('2', 'ALICE')];
  assert.deepEqual(ids(computeNonFollowers(F, G)), ['2']);
});

test('duplicates in followers (overlapping pages) do not break matching', () => {
  const F = [u('1'), u('1'), u('2'), u('2')];
  assert.deepEqual(ids(computeNonFollowers(F, [u('1'), u('2'), u('3')])), ['3']);
});

test('duplicates in following are reported once', () => {
  assert.deepEqual(ids(computeNonFollowers([], [u('7'), u('7'), u('8')])), ['7', '8']);
});

test('preserves following order and does not mutate inputs', () => {
  const F = [u('2')];
  const G = [u('9'), u('2'), u('1')];
  const gCopy = JSON.stringify(G), fCopy = JSON.stringify(F);
  assert.deepEqual(ids(computeNonFollowers(F, G)), ['9', '1']);
  assert.equal(JSON.stringify(G), gCopy);
  assert.equal(JSON.stringify(F), fCopy);
});

test('followers not in following are ignored', () => {
  assert.deepEqual(ids(computeNonFollowers([u('5'), u('6')], [u('6')])), []);
});

test('large lists across partial pages (merge of pages) are exact', () => {
  const G = Array.from({ length: 5000 }, (_, i) => u(String(i)));
  const page1 = G.filter((_, i) => i % 2 === 0 && i < 2500);
  const page2 = G.filter((_, i) => i % 2 === 0 && i >= 2500);
  const F = [...page1, ...page2, ...page1]; // page re-fetched after resume
  const res = computeNonFollowers(F, G);
  assert.equal(res.length, 2500);
  assert.ok(res.every(x => Number(x.id) % 2 === 1));
});
