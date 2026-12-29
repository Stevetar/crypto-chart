#!/usr/bin/env node
// Tools for the daily Claude analysis. No dependencies; prices come from OKX's public index (DXY: ECB rates) through curl, which honours the proxy.
//   node ai/ew.mjs data BTC-USD     candles and zigzag pivots to count waves from, one chart at a time
//   node ai/ew.mjs score            settle open forecasts against real prices, write the record into latest.json
//   node ai/ew.mjs check            refuse a broken latest.json / journal.jsonl (run before every push)
//   node ai/ew.mjs test             self-check
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
const at = f => new URL(f, import.meta.url), json = f => JSON.parse(readFileSync(at(f), 'utf8'));
const journal = () => readFileSync(at('journal.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const iso = ms => new Date(ms).toISOString().slice(0, 16) + 'Z';

const SYMS = ['BTC-USD', 'ETH-USD', 'SOL-USD', 'XRP-USD', 'DOGE-USD', 'DXY']; // every chart on the page
const get = u => JSON.parse(execFileSync('curl', ['-sSL', '--max-time', '20', '--retry', '3', u], { encoding: 'utf8' }));
// DXY as the page builds it (ICE weights on ECB rates): one fixing a day, about 13:15 UTC, so a bar only counts from then
const DXYW = { EUR: .576, JPY: .136, GBP: .119, CAD: .091, SEK: .042, CHF: .036 };
function dxy(rates, weekly) {
  const out = []; let prev;
  for (const d of Object.keys(rates).sort()) {
    const c = 50.14348112 * Object.entries(DXYW).reduce((m, [k, w]) => m * rates[d][k] ** w, 1), o = prev ?? c, ms = Date.parse(d); prev = c;
    const t = weekly ? ms - (new Date(ms).getUTCDay() + 6) % 7 * 864e5 : ms + 13.25 * 36e5, w = out.at(-1);
    if (weekly && w?.[0] === t) { w[2] = Math.max(w[2], c); w[3] = Math.min(w[3], c); w[4] = c; } else out.push([t, o, Math.max(o, c), Math.min(o, c), c]);
  }
  return out;
}

// closed and running bars, oldest first: [ms, o, h, l, c]
function candles(sym, bar, since) {
  if (sym === 'DXY') return dxy(get(`https://api.frankfurter.dev/v1/${iso(since - 5 * 864e5).slice(0, 10)}..?from=USD&to=${Object.keys(DXYW)}`).rates, bar === '1Wutc').filter(r => r[0] >= since);
  let out = [], after = '';
  for (;;) {
    const u = `https://www.okx.com/api/v5/market/history-index-candles?instId=${sym}&bar=${bar}&limit=100${after && '&after=' + after}`;
    const j = get(u);
    if (j.code !== '0') throw Error(j.msg);
    out.push(...j.data.map(r => r.slice(0, 5).map(Number))); after = j.data.at(-1)?.[0];
    if (!after || +after <= since) return out.filter(r => r[0] >= since).reverse();
  }
}
// the page's own zigzag, so Claude and the chart see the same swings
const zigzag = (rows, dev) => { const s = readFileSync(at('../index.html'), 'utf8'), i = s.indexOf('function zigzag('); return Function('rows', s.slice(i, s.indexOf('\nconst fibErr', i)) + ';return zigzag')(rows)(dev); };

// the whole weekly history the page can show: OKX's index, continued back on Binance (USDT) like the page does
function weekly(sym) {
  const r = candles(sym, '1Wutc', Date.parse('1999-01-04'));
  if (sym === 'DXY') return r;
  const old = get(`https://data-api.binance.vision/api/v3/klines?symbol=${sym.split('-')[0]}USDT&interval=1w&limit=1000`).map(k => k.slice(0, 5).map(Number));
  return old.filter(k => k[0] < r[0][0]).concat(r);
}
function data(sym) {
  if (!SYMS.includes(sym)) throw Error('one of ' + SYMS.join(' '));
  // swing sizes in multiples of the median bar range, so a calm index and a wild coin both show a readable number of swings
  for (const [bar, days, ks] of [['1Wutc', 0, sym === 'DXY' ? [11, 6.5] : [4, 2]], ['1Dutc', 460, [4.5, 2.5]], ['4H', 45, [3.5]]]) {
    if (sym === 'DXY' && /H/.test(bar)) continue;
    const r = days ? candles(sym, bar, Date.now() - days * 864e5) : weekly(sym), c = r.at(-1), n = v => +v.toFixed(v < 10 ? 5 : 2);
    const med = r.map(b => (b[2] - b[3]) / b[4]).sort((a, b) => a - b)[r.length >> 1];
    console.log(`\n## ${sym} ${bar}: ${r.length} bars since ${iso(r[0][0]).slice(0, 10)}, last ${iso(c[0])} O ${n(c[1])} H ${n(c[2])} L ${n(c[3])} C ${n(c[4])}`);
    for (const k of ks) console.log(`swings >= ${(med * k * 100).toFixed(1)}% (the last one is still running):\n` + zigzag(r, med * k).slice(-50).map(p => `  ${iso(r[p.i][0])} ${n(p.p)}`).join('\n'));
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
  const of = fs => ({ ...record(fs.filter(f => done[f.id]).map(f => ({ ...f, ...done[f.id] }))), open: fs.filter(f => !done[f.id]).length });
  const rec = { ...of(all), by: Object.fromEntries(SYMS.map(s => [s, of(all.filter(f => f.sym === s))])) };
  if (existsSync(at('latest.json'))) writeFileSync(at('latest.json'), JSON.stringify({ ...json('latest.json'), record: rec }, null, 1) + '\n');
  console.log('record', JSON.stringify({ ...rec, by: undefined }));
}

const PTS = { trend: 2, hline: 1, fib: 2, fibext: 3, ew5: 6, ewdiag: 6, ewabc: 4, ewtri: 6, ewwxy: 4, ewwxyxz: 6 };
function badForecast(f) {
  if (!f.id || !SYMS.includes(f.sym) || !f.why || ![f.entry, f.target, f.invalid, f.p].every(Number.isFinite)) return 'missing field';
  if ((f.target - f.entry) * (f.invalid - f.entry) >= 0) return 'target and invalid must sit on opposite sides of entry';
  if (!(f.p > 0 && f.p < 1)) return 'p must be between 0 and 1';
  if (!(Date.parse(f.by) > Date.parse(f.made))) return 'by must be after made';
}
function badCount(c, sym, old) {
  if (!c.line || !c.detail || !Number.isFinite(c.confirm) || !Number.isFinite(c.invalid)) return 'line, detail, confirm and invalid are required';
  if (c.line.length > 50) return `line is ${c.line.length} characters, 50 at most: a phone cuts the rest`;
  if (c.detail.length > 220) return `detail is ${c.detail.length} characters, 220 at most: it covers the chart`;
  if (!c.drawings?.['1W']?.length) return 'a 1W drawing is required: the weekly count is the main one';
  if (old?.drawings?.['1W'] && JSON.stringify(old.drawings['1W']) !== JSON.stringify(c.drawings['1W']) && !c.weeklyChange) return 'the 1W count changed: say why in weeklyChange';
  for (const [tf, ds] of Object.entries(c.drawings)) {
    if (!['4H', '1D', '1W'].includes(tf)) return `unknown timeframe ${tf}`;
    if (sym === 'DXY' && /H/.test(tf)) return 'DXY has only 1D and 1W';
    if (ds.length > 3) return `${tf}: 3 drawings at most, the chart must stay readable`;
    for (const d of ds) if (d.pts?.length !== PTS[d.tool] || d.pts.some(q => !Number.isFinite(Date.parse(q.t)) || !(q.p > 0))) return `${tf}: bad ${d.tool}`;
  }
}
function check() {
  const l = json('latest.json'), errs = [];
  if (!(Math.abs(Date.now() - Date.parse(l.updated)) < 36e5 * 3)) errs.push('latest.json: updated must be the time of this run (UTC ISO)');
  const show = f => { try { return execFileSync('git', ['show', 'origin/main:ai/' + f], { encoding: 'utf8', cwd: at('.').pathname, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
  const before = JSON.parse(show('latest.json') || '{}').counts || {};
  for (const s of SYMS) if (!l.counts[s]) errs.push(`latest.json: ${s} is missing`);
  for (const [s, c] of Object.entries(l.counts)) { const e = SYMS.includes(s) ? badCount(c, s, before[s]) : 'unknown chart'; if (e) errs.push(`latest.json ${s}: ${e}`); }
  const ids = new Set(); for (const f of journal()) { const e = badForecast(f) || (ids.has(f.id) && 'duplicate id'); ids.add(f.id); if (e) errs.push(`journal ${f.id}: ${e}`); }
  const old = show('journal.jsonl');
  if (!readFileSync(at('journal.jsonl'), 'utf8').startsWith(old)) errs.push('journal.jsonl: past forecasts were changed; only add lines at the end');
  if (errs.length) { console.error(errs.join('\n')); process.exit(1); }
  console.log('ok');
}

function test() {
  const f = { id: 'x', sym: 'BTC-USD', why: 'w', made: '2026-01-01T00:00Z', by: '2026-01-02T00:00Z', entry: 100, target: 130, invalid: 90, p: .4 }, T = Date.parse(f.made), H = 36e5, now = T + 5 * H;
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
  const w = { line: 'a', detail: 'b', confirm: 1, invalid: 2, drawings: { '1W': [{ tool: 'trend', pts: [{ t: '2026-01-01', p: 1 }, { t: '2026-01-02', p: 2 }] }] } }, w2 = structuredClone(w); w2.drawings['1W'][0].pts[1].p = 3;
  assert.equal(badCount(w, 'DXY'), undefined); assert.match(badCount({ ...w, drawings: {} }, 'DXY'), /1W/);
  assert.match(badCount(w2, 'DXY', w), /weeklyChange/); assert.equal(badCount({ ...w2, weeklyChange: 'x' }, 'DXY', w), undefined);
  const one = { EUR: 1, JPY: 1, GBP: 1, CAD: 1, SEK: 1, CHF: 1 }, D = dxy({ '2026-01-05': one, '2026-01-06': { ...one, EUR: .5 } });
  assert.ok(D[0][4] === 50.14348112 && D[1][1] === D[0][4] && Math.abs(D[1][4] - 50.14348112 * .5 ** .576) < 1e-9 && iso(D[1][0]) === '2026-01-06T13:15Z');
  assert.equal(dxy({ '2026-01-05': one, '2026-01-06': one, '2026-01-12': one }, true).length, 2, 'weeks start Monday');
  assert.equal(zigzag([[0, 1, 100, 99], [1, 1, 120, 110], [2, 1, 115, 90]], .1).length, 3);
  console.log('ok');
}
({ data: () => data(process.argv[3] || 'BTC-USD'), score, check, test }[process.argv[2]] || (() => { console.error('data | score | check | test'); process.exit(2); }))();
