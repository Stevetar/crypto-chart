#!/usr/bin/env node
// Tools for the daily Claude analysis. No dependencies; prices come from OKX's public index through curl (it honours the proxy).
//   node ai/ew.mjs data [BTC-USD]   candles and zigzag pivots to count waves from
//   node ai/ew.mjs score            settle open forecasts against real prices, write the record into latest.json
//   node ai/ew.mjs check            refuse a broken latest.json / journal.jsonl (run before every push)
//   node ai/ew.mjs test             self-check
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
const at = f => new URL(f, import.meta.url), json = f => JSON.parse(readFileSync(at(f), 'utf8'));
const journal = () => readFileSync(at('journal.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const iso = ms => new Date(ms).toISOString().slice(0, 16) + 'Z';

// closed and running bars, oldest first: [ms, o, h, l, c]
function candles(sym, bar, since) {
  let out = [], after = '';
  for (;;) {
    const u = `https://www.okx.com/api/v5/market/history-index-candles?instId=${sym}&bar=${bar}&limit=100${after && '&after=' + after}`;
    const j = JSON.parse(execFileSync('curl', ['-sS', '--max-time', '20', '--retry', '3', u], { encoding: 'utf8' }));
    if (j.code !== '0') throw Error(j.msg);
    out.push(...j.data.map(r => r.slice(0, 5).map(Number))); after = j.data.at(-1)?.[0];
    if (!after || +after <= since) return out.filter(r => r[0] >= since).reverse();
  }
}
// the page's own zigzag, so Claude and the chart see the same swings
const zigzag = (rows, dev) => { const s = readFileSync(at('../index.html'), 'utf8'), i = s.indexOf('function zigzag('); return Function('rows', s.slice(i, s.indexOf('\nconst fibErr', i)) + ';return zigzag')(rows)(dev); };

function data(sym) {
  for (const [bar, days, devs] of [['1Wutc', 2600, [.25]], ['1Dutc', 460, [.15, .08]], ['4H', 45, [.045]], ['1H', 12, [.02]]]) {
    const r = candles(sym, bar, Date.now() - days * 864e5), c = r.at(-1);
    console.log(`\n## ${sym} ${bar}: ${r.length} bars, last ${iso(c[0])} O ${c[1]} H ${c[2]} L ${c[3]} C ${c[4]}`);
    for (const d of devs) console.log(`swings >= ${d * 100}% (the last one is still running):\n` + zigzag(r, d).slice(-24).map(p => `  ${iso(r[p.i][0])} ${p.p}`).join('\n'));
  }
}

// a forecast says: from entry, price reaches target before invalid, by the deadline, with probability p
const up = f => f.target > f.entry;
// what a coin-flip market would give the same bet. ponytail: ignores the deadline, so it slightly flatters the baseline
const base = f => Math.abs(f.entry - f.invalid) / (Math.abs(f.entry - f.invalid) + Math.abs(f.target - f.entry));
// { hit: 1 | 0, at, why } once settled, null while open. A bar touching both counts as wrong
function settle(f, rows, now = Date.now()) {
  for (const [t, , h, l] of rows) {
    if (t < Date.parse(f.made)) continue;
    if (t >= Date.parse(f.by)) break;
    if (up(f) ? l <= f.invalid : h >= f.invalid) return { hit: 0, at: iso(t), why: 'invalid' };
    if (up(f) ? h >= f.target : l <= f.target) return { hit: 1, at: iso(t), why: 'target' };
  }
  return now >= Date.parse(f.by) ? { hit: 0, at: f.by, why: 'expired' } : null;
}
function record(list) { // list: settled forecasts with .hit
  const n = list.length, br = g => list.reduce((s, f) => s + (g(f) - f.hit) ** 2, 0) / n, b = n && br(f => f.p), b0 = n && br(base);
  return { settled: n, hits: list.filter(f => f.hit).length, expected: +list.reduce((s, f) => s + base(f), 0).toFixed(1), brier: +b.toFixed(3), brierRandom: +b0.toFixed(3) };
}
function score() {
  const done = existsSync(at('results.json')) ? json('results.json') : {}, all = journal();
  for (const f of all.filter(f => !done[f.id])) {
    const r = settle(f, candles(f.sym, '1H', Date.parse(f.made)));
    if (r) { done[f.id] = r; console.log(`settled ${f.id}: ${r.why} (${r.hit ? 'right' : 'wrong'}) at ${r.at}; said p=${f.p}, random ${base(f).toFixed(2)}`); }
  }
  writeFileSync(at('results.json'), JSON.stringify(done, null, 1) + '\n');
  const rec = { ...record(all.filter(f => done[f.id]).map(f => ({ ...f, ...done[f.id] }))), open: all.filter(f => !done[f.id]).length };
  if (existsSync(at('latest.json'))) writeFileSync(at('latest.json'), JSON.stringify({ ...json('latest.json'), record: rec }, null, 1) + '\n');
  console.log('record', JSON.stringify(rec));
}

const PTS = { trend: 2, hline: 1, fib: 2, fibext: 3, ew5: 6, ewdiag: 6, ewabc: 4, ewtri: 6, ewwxy: 4, ewwxyxz: 6 };
function badForecast(f) {
  if (!f.id || !f.sym || !f.why || ![f.entry, f.target, f.invalid, f.p].every(Number.isFinite)) return 'missing field';
  if ((f.target - f.entry) * (f.invalid - f.entry) >= 0) return 'target and invalid must sit on opposite sides of entry';
  if (!(f.p > 0 && f.p < 1)) return 'p must be between 0 and 1';
  if (!(Date.parse(f.by) > Date.parse(f.made))) return 'by must be after made';
}
function badCount(c) {
  if (!c.line || !c.detail || !Number.isFinite(c.confirm) || !Number.isFinite(c.invalid)) return 'line, detail, confirm and invalid are required';
  if (c.line.length > 50) return `line is ${c.line.length} characters, 50 at most: a phone cuts the rest`;
  if (c.detail.length > 220) return `detail is ${c.detail.length} characters, 220 at most: it covers the chart`;
  for (const [tf, ds] of Object.entries(c.drawings || {})) {
    if (!['1H', '4H', '1D', '1W'].includes(tf)) return `unknown timeframe ${tf}`;
    if (ds.length > 3) return `${tf}: 3 drawings at most, the chart must stay readable`;
    for (const d of ds) if (d.pts?.length !== PTS[d.tool] || d.pts.some(q => !Number.isFinite(Date.parse(q.t)) || !(q.p > 0))) return `${tf}: bad ${d.tool}`;
  }
}
function check() {
  const l = json('latest.json'), errs = [];
  if (!(Math.abs(Date.now() - Date.parse(l.updated)) < 36e5 * 3)) errs.push('latest.json: updated must be the time of this run (UTC ISO)');
  for (const [s, c] of Object.entries(l.counts)) { const e = badCount(c); if (e) errs.push(`latest.json ${s}: ${e}`); }
  const ids = new Set(); for (const f of journal()) { const e = badForecast(f) || (ids.has(f.id) && 'duplicate id'); ids.add(f.id); if (e) errs.push(`journal ${f.id}: ${e}`); }
  let old = ''; try { old = execFileSync('git', ['show', 'origin/main:ai/journal.jsonl'], { encoding: 'utf8', cwd: at('.').pathname, stdio: ['ignore', 'pipe', 'ignore'] }); } catch {}
  if (!readFileSync(at('journal.jsonl'), 'utf8').startsWith(old)) errs.push('journal.jsonl: past forecasts were changed; only add lines at the end');
  if (errs.length) { console.error(errs.join('\n')); process.exit(1); }
  console.log('ok');
}

function test() {
  const f = { id: 'x', sym: 'S', why: 'w', made: '2026-01-01T00:00Z', by: '2026-01-02T00:00Z', entry: 100, target: 130, invalid: 90, p: .4 }, T = Date.parse(f.made), H = 36e5, now = T + 5 * H;
  assert.equal(base(f), .25);
  assert.equal(settle(f, [[T - H, 0, 999, 1, 0], [T, 100, 110, 95, 0]], now), null, 'bars before it was made do not count');
  assert.equal(settle(f, [[T, 100, 131, 95, 0]], now).hit, 1);
  assert.equal(settle(f, [[T, 100, 131, 89, 0]], now).hit, 0, 'both touched = wrong');
  assert.equal(settle(f, [[T + 25 * H, 100, 131, 95, 0]], T + 30 * H).why, 'expired');
  assert.equal(settle({ ...f, target: 70, invalid: 105 }, [[T, 100, 101, 69, 0]], now).hit, 1, 'down forecast');
  assert.deepEqual(record([{ ...f, hit: 1 }, { ...f, hit: 0 }]), { settled: 2, hits: 1, expected: .5, brier: .26, brierRandom: .313 });
  assert.equal(record([]).settled, 0);
  assert.ok(badForecast({ ...f, invalid: 140 })); assert.ok(badForecast({ ...f, p: 1 })); assert.equal(badForecast(f), undefined);
  assert.ok(badCount({ line: 'a', detail: 'b', confirm: 1, invalid: 2, drawings: { '4H': [{ tool: 'ew5', pts: [] }] } }));
  assert.equal(zigzag([[0, 1, 100, 99], [1, 1, 120, 110], [2, 1, 115, 90]], .1).length, 3);
  console.log('ok');
}
({ data: () => data(process.argv[3] || 'BTC-USD'), score, check, test }[process.argv[2]] || (() => { console.error('data | score | check | test'); process.exit(2); }))();
