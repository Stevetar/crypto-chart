#!/usr/bin/env node
// Tools for the daily Claude analysis. No dependencies; prices come from OKX's public index (DXY: ECB rates) through curl, which honours the proxy.
//   node ai/ew.mjs data BTC-USD     candles and zigzag pivots to count waves from, one chart at a time
//   node ai/ew.mjs score            settle open forecasts against real prices, write the record into latest.json
//   node ai/ew.mjs legs             how each 1W wave divides inside (3 or 5) on daily bars; fills in `legs`
//   node ai/ew.mjs fib              rules and Fibonacci ratios of every wave drawn in latest.json
//   node ai/ew.mjs check            refuse a broken latest.json / journal.jsonl (run before every push)
//   node ai/ew.mjs test             self-check
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
const at = f => new URL(f, import.meta.url), json = f => JSON.parse(readFileSync(at(f), 'utf8'));
const journal = () => readFileSync(at('journal.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const iso = ms => new Date(ms).toISOString().slice(0, 16) + 'Z';

const SYMS = ['BTC-USD', 'ETH-USD', 'SOL-USD', 'XRP-USD', 'DOGE-USD', 'XAU-USD', 'DXY']; // every chart on the page
const get = u => JSON.parse(execFileSync('curl', ['-sSL', '--max-time', '20', '--retry', '3', u], { encoding: 'utf8', maxBuffer: 5e7 }));
// DXY as the page builds it (ICE weights on ECB rates): one fixing a day, about 13:15 UTC, so a bar only counts from then
const DXYW = { EUR: .576, JPY: .136, GBP: .119, CAD: .091, SEK: .042, CHF: .036 };
const dxy = (rates, weekly) => fixBars(Object.entries(rates).map(([d, fx]) => [d, 50.14348112 * Object.entries(DXYW).reduce((m, [k, w]) => m * fx[k] ** w, 1)]), weekly);
// gold before OKX's index starts (Oct 2025): one price a day since 1991, as on the page
const gold = weekly => fixBars(get('https://api.frankfurter.dev/v2/rates?base=XAU&quotes=USD&from=1991-01-01').map(d => [d.date, d.rate]), weekly);
function fixBars(days, weekly) {
  const out = []; let prev;
  for (const [d, c] of days.sort(([a], [b]) => a < b ? -1 : 1)) {
    const o = prev ?? c, ms = Date.parse(d); prev = c;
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
// the page's own zigzag and wave rules, so Claude and the chart judge the same way
const page = (from, to, name, rows) => { const s = readFileSync(at('../index.html'), 'utf8'), i = s.indexOf(from); return Function('rows', s.slice(i, s.indexOf(to, i)) + ';return ' + name)(rows); };
const zigzag = (rows, dev) => page('function zigzag(', '\nconst fibErr', 'zigzag', rows)(dev);
const [elliottIssues, diagonalIssues] = page('function elliottIssues(', '\n// close of the bar', '[elliottIssues, diagonalIssues]');

// the whole weekly history the page can show: OKX's index, continued back on Binance (USDT) like the page does
function weekly(sym) {
  const r = candles(sym, '1Wutc', Date.parse('1999-01-04'));
  if (sym === 'DXY') return r;
  const old = sym === 'XAU-USD' ? gold(true) : get(`https://data-api.binance.vision/api/v3/klines?symbol=${sym.split('-')[0]}USDT&interval=1w&limit=1000`).map(k => k.slice(0, 5).map(Number));
  return old.filter(k => k[0] < r[0][0]).concat(r);
}
function data(sym) {
  if (!SYMS.includes(sym)) throw Error('one of ' + SYMS.join(' '));
  // swing sizes in multiples of the median bar range, so a calm index and a wild coin both show a readable number of swings
  for (const [bar, days, ks] of [['1Wutc', 0, sym === 'DXY' ? [11, 6.5] : sym === 'XAU-USD' ? [7.5, 4] : [4, 2]], ['1Dutc', 460, [4.5, 2.5]], ['4H', 45, [3.5]]]) {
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
// Every wave length in one measure per chart, never the one that happens to fit: % (log) for the coins and gold, points for DXY
const scale = (d, sym) => d.pts.map(q => sym === 'DXY' ? q.p : Math.log(q.p));
const LEGS = { ew5: ['53535'], ewdiag: ['33333', '53535'], ewabc: ['535', '335'], ewwxy: ['333'], ewtri: ['33333'], ewwxyxz: ['33333'] };
function badWave(d, sym, legsNeeded) {
  if (!LEGS[d.tool]) return;
  const P = scale(d, sym), s = P[1] > P[0] ? 1 : -1, L = i => Math.abs(P[i] - P[i - 1]), past = (a, b) => (P[a] - P[b]) * s > 0;
  const hard = d.tool === 'ew5' ? elliottIssues(P) : d.tool === 'ewdiag' ? diagonalIssues(P)
    : d.tool === 'ewtri' && (past(3, 1) || past(2, 4) || past(5, 3)) ? ['สามเหลี่ยมไม่หุบ'] : [];
  if (hard.length) return hard.join(', ');
  if (d.legs == null && !legsNeeded) return;
  const g = String(d.legs ?? '').replaceAll('-', '');
  if (!LEGS[d.tool].some(x => g.length === x.length && [...g].every((c, i) => c === '?' || c === x[i]))) return `legs "${d.legs ?? ''}" must fit ${LEGS[d.tool].map(x => [...x].join('-')).join(' or ')}, ? for a leg not checked`;
  if (d.tool === 'ewabc' && g[0] === '5' && !past(2, 0)) return 'B passes the start of a zigzag (5-3-5): a flat or a W-X-Y';
  if (d.tool === 'ewabc' && g[0] === '3' && L(2) < L(1) * .9) return 'B of a flat (3-3-5) must take back 90% of A';
}
// How one leg divides, from the bars inside it. m: [[high, low], ...] in the chart's measure, turned so the leg goes up.
// The two biggest pullbacks are taken as waves 2 and 4: like in size and the rules hold = 5; one dwarfs the other, or no pair makes a clean five = 3; else ?
// ponytail: one degree only. An extended wave can hide the real 2 or 4, and a random walk still reads 5 about 30% of the time: a filter, not proof.
function divides(m) {
  if (m.length < 8) return { n: '?', why: `only ${m.length} bars` };
  const pull = (a, b) => { let hi = a, best = { d: 0 }; for (let i = a + 1; i <= b; i++) { const d = m[hi][0] - m[i][1]; if (d > best.d) best = { d, a: hi, b: i }; if (m[i][0] > m[hi][0]) hi = i; } return best; };
  const E = m.length - 1, one = pull(0, E); if (!one.d) return { n: '?', why: 'no pullback' };
  const two = [pull(0, one.a), pull(one.b, E)].sort((x, y) => y.d - x.d)[0], k = two.d / one.d;
  const at2 = [one, two].filter(x => x.d).sort((x, y) => x.a - y.a), sizes = `second pullback ${k.toFixed(2)} of the biggest`;
  if (k < .382) return { n: '3', why: sizes, at: at2 };
  const bad = elliottIssues([m[0][1], ...at2.flatMap(x => [m[x.a][0], m[x.b][1]]), m[E][0]]);
  if (bad.length) { // the biggest pullback with any other sizeable one: if some pair makes a clean five, the leg can be read both ways
    const all = (a, b) => { const x = pull(a, b); return x.d >= one.d * .382 ? [x, ...all(a, x.a), ...all(x.b, b)] : []; };
    const five = [...all(0, one.a), ...all(one.b, E)].some(x => !elliottIssues([m[0][1], ...[one, x].sort((p, q) => p.a - q.a).flatMap(q => [m[q.a][0], m[q.b][1]]), m[E][0]]).length);
    return five ? { n: '?', why: 'can be 3 or 5', at: at2 } : { n: '3', why: bad.some(b => b.includes('ทับ')) ? 'wave 4 would enter wave 1' : 'no clean five', at: at2 };
  }
  return { n: k >= .5 ? '5' : '?', why: sizes, at: at2 };
}
// daily bars over the whole history (coins: Binance USDT, 1000 a call)
function daily(sym) {
  if (sym === 'DXY') return candles(sym, '1Dutc', Date.parse('1999-01-04'));
  if (sym === 'XAU-USD') { const r = candles(sym, '1Dutc', Date.parse('1999-01-04')); return gold().filter(k => k[0] < r[0][0]).concat(r); }
  for (let out = [], from = 0; ;) {
    const p = get(`https://data-api.binance.vision/api/v3/klines?symbol=${sym.split('-')[0]}USDT&interval=1d&limit=1000&startTime=${from}`).map(k => k.slice(0, 5).map(Number));
    out = out.concat(p); if (p.length < 1000) return out; from = p.at(-1)[0] + 1;
  }
}
// the division the pattern allows at these prices (e.g. no flat when B is shallow) that disagrees with the fewest legs
const bestLegs = (d, sym, got) => LEGS[d.tool].filter(x => !badWave({ ...d, legs: x }, sym, true)).map(x => [x, got.filter((n, i) => n !== '?' && n !== x[i]).length]).sort((a, b) => a[1] - b[1])[0]?.[0] || LEGS[d.tool][0];
// writes `legs` of every 1W wave into latest.json, so the digits come from one yardstick and never from the pattern's name
function legs() {
  const l = json('latest.json');
  for (const [s, c] of Object.entries(l.counts)) {
    const ds = c.drawings['1W'].filter(d => LEGS[d.tool]); if (!ds.length) continue;
    const r = daily(s), f = x => s === 'DXY' ? x : Math.log(x);
    for (const d of ds) {
      const up0 = d.pts[1].p > d.pts[0].p ? 1 : -1;
      const I = d.pts.map((q, i) => { const hi = (i % 2 ? 1 : -1) * up0 > 0, t = Date.parse(q.t); let b = -1; // the day of the swing inside its week
        r.forEach((k, j) => { if (k[0] >= t && k[0] < t + 7 * 864e5 && (b < 0 || (hi ? k[2] > r[b][2] : k[3] < r[b][3]))) b = j; }); return b; });
      const got = I.slice(1).map((e, i) => { const up = d.pts[i + 1].p > d.pts[i].p;
        return I[i] < 0 || e < 0 ? { n: '?', why: 'no daily bars' } : divides(r.slice(I[i], e + 1).map(k => up ? [f(k[2]), f(k[3])] : [-f(k[3]), -f(k[2])])); });
      const want = bestLegs(d, s, got.map(g => g.n));
      d.legs = got.map((g, i) => g.n === want[i] ? g.n : '?').join('-');
      console.log(`${s} ${d.tool} "${d.text || ''}" legs ${d.legs}`);
      got.forEach((g, i) => console.log(`  ${d.pts[i].p} > ${d.pts[i + 1].p}: reads as ${g.n} (${g.why})${(g.at || []).map(x => ` ${iso(r[I[i] + x.a][0]).slice(0, 10)}..${iso(r[I[i] + x.b][0]).slice(0, 10)}`)}${g.n !== '?' && g.n !== want[i] ? '  <-- AGAINST this pattern' : ''}`));
    }
  }
  writeFileSync(at('latest.json'), JSON.stringify(l, null, 1) + '\n');
}
// Fibonacci ratios of a drawn wave, with the nearest usual ratio and "off" when it is more than 10% away
function fibs(d, sym) {
  const P = scale(d, sym), L = i => Math.abs(P[i] - P[i - 1]), B = [.382, .5, .618, .786], C = [.618, 1, 1.618];
  const T = { ew5: [['2/1', 2, 1, B], ['3/1', 3, 1, [1, 1.618, 2.618]], ['4/3', 4, 3, [.236, .382, .5]], ['5/1', 5, 1, C]], ewabc: [['B/A', 2, 1, [...B, 1, 1.236]], ['C/A', 3, 1, C]], ewwxy: [['X/W', 2, 1, [...B, 1]], ['Y/W', 3, 1, C]] };
  T.ewdiag = [['2/1', 2, 1, [.618, .786]], ['3/1', 3, 1, [.618, .786]], ['4/3', 4, 3, [.618, .786]], ['5/3', 5, 3, [.618, .786]]]; T.ewtri = [2, 3, 4, 5].map(i => [' ABCDE'[i] + '/' + ' ABCDE'[i - 1], i, i - 1, [.618, .786]]); T.ewwxyxz = [...T.ewwxy, ['X2/Y', 4, 3, B], ['Z/W', 5, 1, C]];
  return (T[d.tool] || []).map(([name, i, j, F]) => { const x = L(i) / L(j), f = F.reduce((a, b) => Math.abs(b - x) < Math.abs(a - x) ? b : a); return `${name} ${x.toFixed(2)} ${Math.abs(x / f - 1) <= .1 ? '~' + f : 'off (' + f + ')'}`; });
}
const fib = () => { for (const [s, c] of Object.entries(json('latest.json').counts)) for (const [tf, ds] of Object.entries(c.drawings)) for (const d of ds) if (LEGS[d.tool])
  console.log(`${s} ${tf} ${d.tool} "${d.text || ''}" legs ${d.legs || '-'} [${s === 'DXY' ? 'points' : '%'}]: ${fibs(d, s).join(' | ')} | ${badWave(d, s, tf === '1W') || 'rules ok'}`); };
function badCount(c, sym, old) {
  if (!c.line || !c.detail || !Number.isFinite(c.confirm) || !Number.isFinite(c.invalid)) return 'line, detail, confirm and invalid are required';
  if (c.line.length > 50) return `line is ${c.line.length} characters, 50 at most: a phone cuts the rest`;
  if (c.detail.length > 220) return `detail is ${c.detail.length} characters, 220 at most: it covers the chart`;
  const waves = x => JSON.stringify(x.drawings['1W'].map(d => [d.tool, d.pts])); // legs and text may be filled in later
  if (!c.drawings?.['1W']?.length) return 'a 1W drawing is required: the weekly count is the main one';
  if (old?.drawings?.['1W'] && waves(old) !== waves(c) && !c.weeklyChange) return 'the 1W count changed: say why in weeklyChange';
  for (const [tf, ds] of Object.entries(c.drawings)) {
    if (!['4H', '1D', '1W'].includes(tf)) return `unknown timeframe ${tf}`;
    if (sym === 'DXY' && /H/.test(tf)) return 'DXY has only 1D and 1W';
    if (ds.length > 3) return `${tf}: 3 drawings at most, the chart must stay readable`;
    for (const d of ds) if (d.pts?.length !== PTS[d.tool] || d.pts.some(q => !Number.isFinite(Date.parse(q.t)) || !(q.p > 0))) return `${tf}: bad ${d.tool}`;
    for (const d of ds) { const e = badWave(d, sym, tf === '1W'); if (e) return `${tf} ${d.tool} "${d.text || ''}": ${e}`; }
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
  const W = (tool, legs, ...p) => ({ tool, legs, pts: p.map(x => ({ t: '2026-01-01', p: x })) }), bad = (...a) => badWave(W(...a), 'DXY', true);
  assert.equal(bad('ew5', '5-3-5-3-5', 10, 20, 15, 35, 25, 40), undefined);
  assert.match(bad('ew5', '?????', 10, 20, 9, 35, 25, 40), /คลื่น 2/); assert.match(bad('ew5', '?????', 10, 20, 15, 35, 19, 40), /คลื่น 4/); assert.match(bad('ew5', '?????', 10, 30, 20, 38, 31, 60), /คลื่น 3/);
  assert.equal(bad('ewabc', '5-3-?', 10, 20, 15, 25), undefined); assert.match(bad('ewabc', '5-3-5', 10, 20, 9, 25), /zigzag/); assert.match(bad('ewabc', '3-3-5', 10, 20, 15, 25), /90%/);
  assert.match(bad('ewabc', undefined, 10, 20, 15, 25), /legs/); assert.match(bad('ewwxy', '5-3-5', 10, 20, 15, 25), /legs/); assert.match(bad('ewtri', '33333', 10, 20, 12, 21, 13, 17), /สามเหลี่ยม/); assert.equal(bad('ewtri', '33333', 10, 20, 12, 18, 13, 17), undefined);
  const path = (...p) => p.slice(1).flatMap((b, i) => Array.from({ length: 5 }, (_, j) => p[i] + (b - p[i]) * (j + 1) / 5)).map(x => [x, x]), reads = (...p) => divides([[p[0], p[0]], ...path(...p)]).n;
  assert.equal(reads(0, 10, 5, 30, 23, 40), '5'); assert.equal(reads(0, 20, 8, 30), '3', 'one pullback'); assert.equal(reads(0, 20, 10, 25, 15, 40), '3', '4 enters 1'); assert.equal(reads(0, 10, 0, 20).length, 1); assert.equal(divides([[1, 0], [2, 1]]).n, '?');
  assert.equal(bestLegs(W('ewabc', '', 10, 20, 15, 25), 'DXY', ['3', '3', '5']), '535', 'B too shallow for a flat'); assert.equal(bestLegs(W('ewabc', '', 10, 20, 10.5, 25), 'DXY', ['3', '3', '5']), '335');
  assert.deepEqual(fibs(W('ewwxy', '', 100, 50, 75, 37.5), 'BTC-USD'), ['X/W 0.58 ~0.618', 'Y/W 1.00 ~1']); assert.equal(fibs(W('ewwxy', '', 100, 50, 75, 37.5), 'DXY')[1], 'Y/W 0.75 off (0.618)');
  const one = { EUR: 1, JPY: 1, GBP: 1, CAD: 1, SEK: 1, CHF: 1 }, D = dxy({ '2026-01-05': one, '2026-01-06': { ...one, EUR: .5 } });
  assert.ok(D[0][4] === 50.14348112 && D[1][1] === D[0][4] && Math.abs(D[1][4] - 50.14348112 * .5 ** .576) < 1e-9 && iso(D[1][0]) === '2026-01-06T13:15Z');
  assert.equal(dxy({ '2026-01-05': one, '2026-01-06': one, '2026-01-12': one }, true).length, 2, 'weeks start Monday');
  assert.equal(zigzag([[0, 1, 100, 99], [1, 1, 120, 110], [2, 1, 115, 90]], .1).length, 3);
  console.log('ok');
}
({ data: () => data(process.argv[3] || 'BTC-USD'), score, legs, fib, check, test }[process.argv[2]] || (() => { console.error('data | score | legs | fib | check | test'); process.exit(2); }))();
