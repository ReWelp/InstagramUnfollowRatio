import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};
const g = await import('../src/utils/session-guard.ts');

const MIN = 60 * 1000;
const adv = (ms: number) => mock.timers.tick(ms);
let now = Date.parse('2024-03-10T12:00:00Z');
beforeEach(() => { store.clear(); now = Date.parse('2024-03-10T12:00:00Z'); mock.timers.enable({ apis: ['Date'], now }); });
afterEach(() => { mock.timers.reset(); });

test('first run ok, immediate re-run blocked with remaining wait', () => {
  assert.equal(g.recordScriptRun().ok, true);
  adv(1 * MIN);
  const r = g.recordScriptRun();
  assert.equal(r.ok, false);
  assert.equal(r.extraDelayMs, 7 * MIN);
});

test('runs up to the daily limit (6) are clean; the 7th warns', () => {
  for (let i = 1; i <= 6; i++) {
    const r = g.recordScriptRun();
    assert.equal(r.ok, true);
    assert.equal(r.warning, undefined, `run ${i}`);
    adv(9 * MIN);
  }
  const r7 = g.recordScriptRun();
  assert.equal(r7.ok, true);
  assert.ok(r7.warning);
  assert.equal(r7.extraDelayMs, 5000);
});

test('scan pages: hard cooldown after 300 pages/day', () => {
  let last;
  for (let i = 0; i < 300; i++) { last = g.recordScanPage(); assert.equal(last.ok, true); }
  const over = g.recordScanPage();
  assert.equal(over.ok, false);
  assert.equal(over.extraDelayMs, 15 * MIN);
});

test('ratio fetches: hard cooldown after 200/day', () => {
  for (let i = 0; i < 200; i++) assert.equal(g.recordRatioFetch().ok, true);
  assert.equal(g.recordRatioFetch().ok, false);
});

test('counters reset on a new calendar day', () => {
  for (let i = 0; i < 301; i++) g.recordScanPage();
  assert.equal(g.recordScanPage().ok, false);
  adv(24 * 60 * MIN);
  assert.equal(g.recordScanPage().ok, true);
  assert.equal(g.getSessionStats().scanPages, 1);
});

