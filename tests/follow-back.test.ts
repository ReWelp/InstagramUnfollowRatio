import { test } from 'node:test';
import assert from 'node:assert/strict';
// Target: pure, import-free module exposing
//   computeNonFollowers<T extends { id: string | number }>(
//     followers: ReadonlyArray<{ id: string | number }>, following: ReadonlyArray<T>): T[]
import {
  computeNonFollowers,
  classifyFollowersPage,
  isFollowersWalkComplete,
  isFollowerCountPlausible,
  parseFollowerCountFromOgDescription,
} from '../src/utils/follow-back.ts';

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

// ─── classifyFollowersPage / isFollowersWalkComplete ─────────────────────────

test('classifyFollowersPage: has_more===true without cursor retries incomplete', () => {
  for (const next_max_id of [undefined, null, '']) {
    for (const isFirstPage of [true, false]) {
      const page = { users: [u('1')], has_more: true, next_max_id };
      assert.equal(classifyFollowersPage(page, isFirstPage), 'retry_incomplete');
      assert.equal(isFollowersWalkComplete(page, isFirstPage), false);
    }
  }
});

test('classifyFollowersPage: empty page behavior across has_more and isFirstPage', () => {
  // has_more === true without cursor: always retry_incomplete
  for (const isFirstPage of [true, false]) {
    assert.equal(classifyFollowersPage({ users: [], has_more: true }, isFirstPage), 'retry_incomplete');
    assert.equal(classifyFollowersPage({ has_more: true }, isFirstPage), 'retry_incomplete');
    assert.equal(isFollowersWalkComplete({ users: [], has_more: true }, isFirstPage), false);
  }

  // Empty page WITH cursor and has_more === true (real live Instagram response): continue via next_max_id
  for (const isFirstPage of [true, false]) {
    assert.equal(classifyFollowersPage({ users: [], has_more: true, next_max_id: 'c1' }, isFirstPage), 'continue');
    assert.equal(isFollowersWalkComplete({ users: [], has_more: true, next_max_id: 'c1' }, isFirstPage), false);
  }

  // has_more === false without cursor: always complete (explicitly finished)
  for (const isFirstPage of [true, false]) {
    assert.equal(classifyFollowersPage({ users: [], has_more: false }, isFirstPage), 'complete');
    assert.equal(isFollowersWalkComplete({ users: [], has_more: false }, isFirstPage), true);
  }

  // has_more === undefined without cursor: complete on both first and non-first pages
  // (never retry_incomplete on omitted has_more + no cursor; count check catches silent truncation)
  for (const isFirstPage of [true, false]) {
    assert.equal(classifyFollowersPage({ users: [] }, isFirstPage), 'complete');
    assert.equal(isFollowersWalkComplete({ users: [] }, isFirstPage), true);
    assert.equal(classifyFollowersPage({ users: undefined }, isFirstPage), 'complete');
  }

  // Empty page with cursor and has_more !== false: continue (caller guards stuck cursor + consecutive empties)
  assert.equal(classifyFollowersPage({ users: [], next_max_id: 'c1' }, false), 'continue');
  assert.equal(isFollowersWalkComplete({ users: [], next_max_id: 'c1' }, false), false);
  assert.equal(classifyFollowersPage({ users: [], next_max_id: 'c1' }, true), 'continue');
});

test('classifyFollowersPage: non-empty pages continue vs complete', () => {
  // Cursor present and has_more !== false => continue
  assert.equal(classifyFollowersPage({ users: [u('1')], next_max_id: 'c1', has_more: true }, true), 'continue');
  assert.equal(classifyFollowersPage({ users: [u('1')], next_max_id: 'c1', has_more: true }, false), 'continue');
  assert.equal(classifyFollowersPage({ users: [u('1')], next_max_id: 'c1' }, false), 'continue');
  assert.equal(isFollowersWalkComplete({ users: [u('1')], next_max_id: 'c1', has_more: true }, false), false);

  // has_more === false => complete even if stale cursor is present
  assert.equal(classifyFollowersPage({ users: [u('1')], next_max_id: 'c1', has_more: false }, false), 'complete');
  assert.equal(classifyFollowersPage({ users: [u('1')], has_more: false }, false), 'complete');
  assert.equal(isFollowersWalkComplete({ users: [u('1')], next_max_id: 'c1', has_more: false }, false), true);

  // No cursor and has_more omitted => complete (normal last page)
  assert.equal(classifyFollowersPage({ users: [u('1')] }, true), 'complete');
  assert.equal(classifyFollowersPage({ users: [u('1')] }, false), 'complete');
  assert.equal(classifyFollowersPage({ users: [u('1')], next_max_id: null }, false), 'complete');
  assert.equal(classifyFollowersPage({ users: [u('1')], next_max_id: '' }, false), 'complete');
  assert.equal(isFollowersWalkComplete({ users: [u('1')] }, false), true);
});

// ─── isFollowerCountPlausible ────────────────────────────────────────────────

test('isFollowerCountPlausible: fails open on null/undefined/non-positive/non-finite expectedCount', () => {
  for (const expected of [null, undefined, 0, -5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(isFollowerCountPlausible(0, expected), true);
    assert.equal(isFollowerCountPlausible(10, expected), true);
  }
});

test('isFollowerCountPlausible: default tolerance boundaries (maxMissing=5, minRatio=0.9)', () => {
  // Small count: missing <= 5 passes even below 90%
  assert.equal(isFollowerCountPlausible(5, 10), true);
  assert.equal(isFollowerCountPlausible(4, 10), false);

  // Large count: ratio == 0.9 passes, just below fails
  assert.equal(isFollowerCountPlausible(90, 100), true);
  assert.equal(isFollowerCountPlausible(89, 100), false);
  assert.equal(isFollowerCountPlausible(95, 100), true);

  // Indexed count exceeds expected (e.g. new follower during scan)
  assert.equal(isFollowerCountPlausible(105, 100), true);
});

test('isFollowerCountPlausible: respects custom minRatio and maxMissingTolerance', () => {
  assert.equal(isFollowerCountPlausible(8, 10, 0.95, 2), true);
  assert.equal(isFollowerCountPlausible(7, 10, 0.95, 2), false);
  assert.equal(isFollowerCountPlausible(80, 100, 0.8, 5), true);
  assert.equal(isFollowerCountPlausible(79, 100, 0.8, 5), false);
});

// ─── parseFollowerCountFromOgDescription ─────────────────────────────────────

test('parseFollowerCountFromOgDescription: parses plain, grouped, and compact counts', () => {
  assert.equal(parseFollowerCountFromOgDescription('623 Followers, 540 Following, 12 Posts - See Instagram photos'), 623);
  assert.equal(parseFollowerCountFromOgDescription('1,234 Followers, 300 Following'), 1234);
  assert.equal(parseFollowerCountFromOgDescription('1.234 Followers, 300 Following'), 1234);
  assert.equal(parseFollowerCountFromOgDescription('1.5K Followers, 200 Following'), 1500);
  assert.equal(parseFollowerCountFromOgDescription('12K Followers, 200 Following'), 12000);
  assert.equal(parseFollowerCountFromOgDescription('2.3M Followers, 10 Following'), 2300000);
  assert.equal(parseFollowerCountFromOgDescription('No follower count here'), null);
  assert.equal(parseFollowerCountFromOgDescription(null), null);
  assert.equal(parseFollowerCountFromOgDescription(''), null);
});
