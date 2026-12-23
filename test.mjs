// Run: node test.mjs [path/to/lightweight-charts.standalone.production.js] [path/to/xlsx.full.min.js]
// Mocks OKX REST + WebSocket so it runs offline. Without a lib path the CDN is used.
import { createRequire } from 'module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { readFileSync } from 'fs';
import assert from 'assert';

const [lib, xlsxLib] = process.argv.slice(2);
const b = await chromium.launch();
const menuClick = async (pg, s) => { await pg.click('#more summary'); await pg.click(s); }; // these sit in the ⋯ menu
const p = await b.newPage();
await p.addInitScript(() => { window.FIREBASE_CONFIG = null; }); // main checks run local-only; the sync test below fakes Firebase
const errors = [];
p.on('pageerror', e => errors.push(e.message));
if (lib) await p.route('**/lightweight-charts*', r => r.fulfill({ body: readFileSync(lib), contentType: 'text/javascript' }));
// OKX returns newest first, prices as strings
const row = (ts, c) => [String(ts), c, c, c, c, '1', '1', '1', '1'];
let historyCalls = 0;
await p.route('https://www.okx.com/**', r => {
  const u = new URL(r.request().url());
  // OKX returns newest first; history-candles returns bars strictly before `after`, empty when exhausted
  const data = /history-(index-)?candles$/.test(u.pathname)
    ? (historyCalls++, u.searchParams.get('after') === '1700000000000' ? [row(1699996400000, '99'), row(1699992800000, '98')] : [])
    : [['1700003600000', '101', '103', '100', '102', '1', '1', '1', '1'], ['1700000000000', '100', '102', '99', '101', '1', '1', '1', '1']];
  r.fulfill({ json: { code: '0', msg: '', data } });
});
await p.routeWebSocket('wss://ws.okx.com:8443/ws/v5/business', ws => ws.onMessage(m => {
  if (m === 'ping') return ws.send('pong');
  ws.send(JSON.stringify({ arg: {}, data: [['1700003600000', '101', '105', '100', '104', '1', '1', '1', '0']] }));
}));

// once OKX's index history runs out, older bars continue from Binance (oldest first, numbers for times)
let bnCalls = 0;
await p.route('https://data-api.binance.vision/**', r => { bnCalls++; const end = +new URL(r.request().url()).searchParams.get('endTime');
  r.fulfill({ json: end === 1699992800000 - 1 ? [[1279411200000, '0.05', '0.09', '0.04', '0.08'], [1500000000000, '1', '1', '1', '1']] : [] }); });

if (xlsxLib) await p.route('**/xlsx.full.min.js', r => r.fulfill({ body: readFileSync(xlsxLib), contentType: 'text/javascript' }));
const seen = [];
p.on('request', r => r.url().includes('okx.com') && seen.push(new URL(r.url()).pathname));
await p.goto('file://' + new URL('index.html', import.meta.url).pathname);
await p.waitForFunction(() => document.getElementById('status').textContent.includes('2 แท่ง'));
await p.waitForTimeout(500);

const c = await p.evaluate(() => toCandle(['1700000000000', '1', '2', '0.5', '1.5']));
const tz = await p.evaluate(() => TZ);
assert.deepEqual(c, { time: 1700000000 + tz, open: 1, high: 2, low: 0.5, close: 1.5 });
const data = await p.evaluate(() => series.data());
assert.equal(data.length, 4, 'only 2 bars fit on screen, so older ones load from the left edge');
assert.ok(data.every((d, i) => !i || data[i - 1].time < d.time), 'oldest first, no gaps in order');
assert.equal(data[3].close, 104, 'live update applied');

assert.ok(seen.includes('/api/v5/market/index-candles'), 'index endpoint used: ' + seen);

// "All" switches to daily, pages OKX index history until empty, then continues on Binance
await menuClick(p, '#all');
await p.waitForFunction(() => document.getElementById('status').textContent.includes('ครบทั้งหมด'));
assert.equal(await p.inputValue('#bar'), '1Dutc');
assert.ok(historyCalls >= 2, 'kept paging until empty');
const idx = await p.evaluate(() => series.data());
assert.deepEqual(idx.slice(0, 5).map(d => d.close), [0.08, 1, 98, 99, 101], 'Binance bars first, then OKX history');
assert.ok(bnCalls >= 2, 'kept paging Binance until empty');
assert.ok(idx.every((d, i) => !i || idx[i - 1].time < d.time), 'still strictly ordered');

// RSI: Wilder's smoothing, checked against hand-computed values
const r = await p.evaluate(() => {
  const up = Array.from({ length: 20 }, (_, i) => i);           // only gains -> 100
  const down = up.map(x => -x);                                  // only losses -> 0
  const zig = Array.from({ length: 30 }, (_, i) => i % 2);       // equal +1/-1 -> 50 at n, stays near 50
  // n=2, closes 1,2,1,3: seed avg gain .5, loss .5 -> 50; then gain (.5+2)/2=1.25, loss .25 -> 100-100/6
  return [rsi(up).at(-1), rsi(down).at(-1), rsi(zig)[14], rsi([1, 2, 1, 3], 2)];
});
assert.equal(r[0], 100); assert.equal(r[1], 0); assert.ok(Math.abs(r[2] - 50) < 5, 'zigzag RSI ~50: ' + r[2]);
assert.deepEqual(r[3].slice(2).map(x => +x.toFixed(4)), [50, +(100 - 100 / 6).toFixed(4)]);

// EMA: SMA seed then 2/(n+1) smoothing. closes 1..5, n=3 -> seed 2 at i=2, then .5*4+.5*2=3, .5*5+.5*3=4
const em = await p.evaluate(() => [ema([1, 2, 3, 4, 5], 3).slice(2), ema(Array(300).fill(7), 200).at(-1), ema([1, 2], 3).length, emaLines.length]);
assert.deepEqual(em[0], [2, 3, 4]); assert.ok(Math.abs(em[1] - 7) < 1e-9, 'flat price -> flat EMA'); assert.equal(em[2], 0, 'not enough bars -> nothing'); assert.equal(em[3], 4);

// Elliott impulse hard rules (points 0..5)
const ew = await p.evaluate(() => [
  elliottIssues([100, 120, 110, 150, 135, 160]),   // valid up impulse
  elliottIssues([160, 140, 150, 110, 125, 100]),   // valid down impulse
  elliottIssues([100, 120, 95, 130, 118, 160]),    // wave 2 below start, wave 4 into wave 1
  elliottIssues([100, 130, 125, 140, 135, 170]),   // wave 3 shortest (15 vs 30 and 35), other rules fine
]);
assert.deepEqual(ew[0], []); assert.deepEqual(ew[1], []);
assert.deepEqual(ew[2], ['คลื่น 2 ย่อเกินจุดเริ่มคลื่น 1', 'คลื่น 4 ทับโซนคลื่น 1']);
assert.deepEqual(ew[3], ['คลื่น 3 สั้นที่สุด']);

// Fib retracement: the user's own TradingView numbers (0% 85,268.96 -> 100% 40,777.50)
const fb = await p.evaluate(() => fibLevels(85268.96, 40777.50).map(f => [+(f.lv * 100).toFixed(2), f.price]));
const tv = [[0, 85268.96], [10, 80819.82], [33.33, 70439.96], [38.2, 68273.22], [50, 63023.23], [61.8, 57773.24], [78.6, 50298.68], // as shown in TradingView
  [81, 49230.88], [88.7, 45805.04], [100, 40777.50], [123.6, 30277.52], [138.2, 23781.77], [161.8, 13281.78], [200, -3713.95]];
assert.deepEqual(fb.map(f => f[0]), tv.map(f => f[0]), 'same 14 levels');
fb.forEach((f, i) => assert.ok(Math.abs(f[1] - tv[i][1]) <= 0.02, `${f[0]}%: ${f[1]} vs TradingView ${tv[i][1]}`)); // TV rounds its inputs for display

// Fib extension: A->B move, C pullback, level = C + (B-A)*lv
const fx = await p.evaluate(() => [fibExtLevels(100, 200, 150), fibExtLevels(200, 100, 150)].map(l => l.map(f => [f.lv, +f.price.toFixed(4)])));
assert.deepEqual(fx[0].map(f => f[0]), [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236], 'TradingView default extension levels');
assert.deepEqual(fx[0].filter(f => [0, 1, 1.618, 4.236].includes(f[0])), [[0, 150], [1, 250], [1.618, 311.8], [4.236, 573.6]], 'up move');
assert.deepEqual(fx[1].filter(f => [0, 1, 1.618].includes(f[0])), [[0, 150], [1, 50], [1.618, -11.8]], 'down move projects down');

// Diagonal rules: overlap of 4 into 1 is fine, 4 below 2 is not
const dg = await p.evaluate(() => [
  diagonalIssues([100, 120, 105, 135, 108, 150]), diagonalType([100, 120, 105, 135, 108, 150]),   // expanding, 4 overlaps 1: ok
  diagonalIssues([100, 130, 110, 130, 118, 125]), diagonalType([100, 130, 110, 130, 118, 125]),   // contracting: ok
  diagonalIssues([100, 120, 105, 135, 103, 150]),                                                 // 4 below 2
  diagonalIssues([100, 120, 95, 135, 108, 150]),                                                  // 2 below start
]);
assert.deepEqual(dg, [[], 'Expanding Diagonal', [], 'Contracting Diagonal', ['คลื่น 4 ลงเลยจุด 2'], ['คลื่น 2 ย่อเกินจุดเริ่มคลื่น 1']]); // 4 (108) is above 2 (95), so only rule 2 breaks

// close-price rule check: close of the bar a point sits in, drawn price beyond the data
const cl = await p.evaluate(() => [closeAt(toCandle(rows[1]).time + 10, 999), +rows[1][4], closeAt(toCandle(rows.at(-1)).time + 10 * BAR_MS[cur.bar] / 1000, 999), closeAt(toCandle(rows[0]).time - 1, 7)]);
assert.equal(cl[0], cl[1], 'inside a bar -> its close'); assert.equal(cl[2], 999, 'past the last bar -> drawn price'); assert.equal(cl[3], 7, 'before the first bar -> drawn price');
// RSI lives in its own pane
assert.equal(await p.evaluate(() => chart.panes().length), 2, 'price pane + RSI pane');

// candle countdown
const cdv = await p.evaluate(() => [fmtLeft(45e3), fmtLeft(3725e3), fmtLeft((2 * 86400 + 5 * 3600 + 59) * 1e3), fmtLeft(-5e3),
  barLeft(Date.UTC(2026, 0, 1, 10), '1H', Date.UTC(2026, 0, 1, 10, 47, 30)), barLeft(Date.UTC(2026, 0, 5), '1Wutc', Date.UTC(2026, 0, 6))]);
assert.deepEqual(cdv, ['00:45', '01:02:05', '2d 05h', '00:00', 750e3, 6 * 864e5]);

// Trade import: date formats people actually have in Excel
const pt = await p.evaluate(() => [
  parseTime('15/03/2024 14:30'), parseTime('15/03/2567 14:30'), new Date(2024, 2, 15, 14, 30).getTime(),
  parseTime('2024-03-15 14:30:00', true), Date.UTC(2024, 2, 15, 14, 30),
  parseTime(45366.5), new Date(2024, 2, 15, 12).getTime(),
]);
assert.equal(pt[0], pt[2], 'dd/mm/yyyy local'); assert.equal(pt[1], pt[2], 'Buddhist year');
assert.equal(pt[3], pt[4], 'ISO with UTC header'); assert.equal(pt[5], pt[6], 'Excel serial date');

// Import a CSV (Binance-style headers): one buy, one sell, one ETH row that must not show on BTC, one junk row
if (xlsxLib) {
  await p.setInputFiles('#file', { name: 'trades.csv', mimeType: 'text/csv', buffer: Buffer.from(
    'Date(UTC),Pair,Side,Price,Executed\n' +
    '2023-11-14 21:40:00,BTCUSDT,BUY,"36,500.5",0.1\n' +       // bar starting 21:13:20Z (1699996400)
    '2023-11-14 22:20:00,BTCUSDT,SELL,37000,0.1\n' +           // bar starting 22:13:20Z (1700000000)
    '2023-11-14 22:20:00,ETHUSDT,BUY,2000,1\n' +
    'oops,BTCUSDT,HOLD,1,1\n') });
  await p.waitForFunction(() => document.getElementById('status').textContent.includes('นำเข้า'));
  assert.match(await p.textContent('#status'), /นำเข้า 3 รายการ/);
  const mk = await p.evaluate(() => markersApi.markers().map(m => [m.time - TZ, m.shape, m.text]));
  assert.deepEqual(mk, [[1699996400, 'arrowUp', 'ซื้อ ' + (36500.5).toLocaleString()], [1700000000, 'arrowDown', 'ขาย ' + (37000).toLocaleString()]]);
  assert.equal(await p.evaluate(() => JSON.parse(localStorage.getItem('trades')).length), 3, 'remembered across reloads');

  // Live Google Sheet (Journal layout: US dates, Direction Long/Short, Exit Date/Price, blank BE rows)
  const tabs = {
    Journal: 'No.,Date,Symbol,Direction,Timeframe Signal,Entry Price,SL Price,Exit Price,Exit Date,Result\n' +
      '1,11/14/2023,BTC,Long,4H,"36,500.00","35,000.00","37,000.00",11/15/2023,Win\n' +
      '2,11/13/2023,BTC,Short,4H,"37,100.00","38,000.00",,,\n' +
      '3,10/04/2023,WLD,Long,Weekly,0.58,0.22,0.3073,,Loss\n' +
      '6,,,,,,,,,BE\n',
    // buy log: no side column, header says ซื้อ
    Crypto: 'วันที่ซื้อ,เหรียญที่ถือ,ราคาที่ซื้อ (USD),จำนวนเหรียญ,สถานะ\n' +
      '12/19/2023,BTC,"42,978.10",0.00215,กำไร\n08/06/2024,ETH,"2,456.50",0.033,ขาดทุน\n',
    // old layout: Day/List headers, year-only rows, trailing spaces, mixed-case coins, a row duplicated from Crypto
    'Crypto(old)': ',,เหตุผลที่เข้า,Day,List,ราคา(coin),ประเภท,ราคาซื้อ,Result,ราคาที่ขาย\n' +
      ',,,12/19/2023,BTC,"42,978.10",DCA,120.29,278.19,\n,,,"2,024.00",BTC,"62,786.00",DCA,21.00,,\n' +
      ',,,07/24/2025,ETH ,"3,583.00",,151.00,-2.00,\n,,,08/05/2024,Sol,130.80,Trade,41.00,-5.29,\n' +
      ',,,09/01/2025,BTC,"78,557.00",DCA,210.97,,\n',  // no Result yet = still holding
  };
  const asked = [];
  await p.route('https://docs.google.com/**', r => {
    const u = new URL(r.request().url()); asked.push(u.searchParams.get('sheet'));
    assert.equal(u.searchParams.get('headers'), '1');
    r.fulfill({ contentType: 'text/csv', body: tabs[u.searchParams.get('sheet')] });
  });
  await p.evaluate(() => { localStorage.setItem('sheet', 'https://docs.google.com/spreadsheets/d/ABC123/edit?usp=drivesdk'); return pullSheet(); });
  assert.deepEqual(asked.sort(), ['Crypto', 'Crypto(old)', 'Journal'], 'reads all three tabs');
  assert.match(await p.textContent('#sheetStatus'), /ชีท: 9 รายการ/, await p.textContent('#sheetStatus'));
  const tr = await p.evaluate(() => trades.map(t => [t.ms, t.side, t.price, t.sym, t.label || '']));
  const d = (y, m, dd) => new Date(y, m - 1, dd).getTime();
  const has = row => assert.ok(tr.some(x => JSON.stringify(x) === JSON.stringify(row)), 'missing ' + row + ' in ' + JSON.stringify(tr));
  has([d(2023, 11, 14), 'buy', 36500, 'BTC', '']); has([d(2023, 11, 15), 'sell', 37000, 'BTC', 'ปิด']);   // Journal Long + exit
  has([d(2023, 11, 13), 'sell', 37100, 'BTC', '']);                                                     // Journal Short
  has([d(2023, 12, 19), 'buy', 42978.1, 'BTC', '']); has([d(2024, 8, 6), 'buy', 2456.5, 'ETH', '']);    // Crypto tab, all buys
  has([d(2025, 7, 24), 'buy', 3583, 'ETH', '']); has([d(2024, 8, 5), 'buy', 130.8, 'SOL', '']);         // Crypto(old): Day/List, trimmed, upper-cased
  assert.equal(tr.filter(x => x[0] === d(2023, 12, 19)).length, 1, 'duplicate across tabs kept once');
  assert.ok(!tr.some(x => x[2] === 62786), 'year-only "2,024.00" row skipped, not guessed');

  // closed (Result / exit filled) vs still holding, merged across tabs
  const cl = await p.evaluate(() => Object.fromEntries(trades.map(t => [t.sym + ' ' + t.price + (t.label || ''), t.closed])));
  assert.equal(cl['BTC 36500'], true, 'Journal Win');            assert.equal(cl['BTC 37100'], false, 'Journal no Result');
  assert.equal(cl['BTC 42978.1'], true, 'open in Crypto tab but Result in Crypto(old) -> closed');
  assert.equal(cl['ETH 2456.5'], false, 'Crypto tab only: holding'); assert.equal(cl['BTC 78557'], false, 'no Result: holding');
  assert.equal(cl['SOL 130.8'], true);
  const col = await p.evaluate(() => { const t = trades; trades = [{ ms: +rows.at(-1)[0], side: 'buy', price: 1, sym: '', closed: true }, { ms: +rows.at(-2)[0], side: 'buy', price: 2, sym: '', closed: false }]; marks(); const m = markersApi.markers().map(m => m.color); trades = t; marks(); return m; });
  assert.deepEqual(col, ['#26a69a', '#ef5350'], 'holding green, closed red');
  assert.equal(await p.evaluate(() => typeof sheetTimer), 'number', 'keeps polling');
  // a sheet with no day >12 stays day-first (Thai default)
  assert.equal(await p.evaluate(() => isMdy(['05/03/2024', '01/02/2024'])), false);
}
assert.deepEqual(errors, []);
assert.equal(await p.evaluate(() => $('sync').hidden), true, 'no Firebase config -> no login button, local-only as before');
await b.close();

// ---- OKX blocked (e.g. Thai mobile data): falls back to Binance market-data hosts ----
{
  const b3 = await chromium.launch(), pg = await b3.newPage(), errs = [];
  pg.on('pageerror', e => errs.push(e.message));
  await pg.addInitScript(() => { window.FIREBASE_CONFIG = null; });
  if (lib) await pg.route('**/lightweight-charts*', r => r.fulfill({ body: readFileSync(lib), contentType: 'text/javascript' }));
  await pg.route('https://www.okx.com/**', r => r.abort('connectionrefused'));
  let bnUrls = [];
  await pg.route('https://data-api.binance.vision/**', r => { const u = new URL(r.request().url()); bnUrls.push(u.search);
    r.fulfill({ json: u.searchParams.get('endTime') ? [] : [[1700000000000, '100', '102', '99', '101', '5', 1700003599999], [1700003600000, '101', '103', '100', '102', '5', 1700007199999]] }); });
  let wsUrl = '';
  await pg.routeWebSocket(/binance\.vision/, ws => { wsUrl = ws.url(); setTimeout(() => ws.send(JSON.stringify({ e: 'kline', k: { t: 1700003600000, o: '101', h: '106', l: '100', c: '105' } })), 100); });
  await pg.routeWebSocket(/okx/, ws => ws.close());
  await pg.goto('file://' + new URL('index.html', import.meta.url).pathname);
  await pg.waitForFunction(() => /Binance/.test(document.getElementById('status').textContent));
  await pg.waitForTimeout(400);
  assert.match(await pg.textContent('#status'), /BTC-USD \(Binance BTCUSDT\) · \d+ แท่ง/);
  assert.match(bnUrls[0], /symbol=BTCUSDT&interval=1h/, 'maps BTC-USD 1H -> BTCUSDT 1h');
  assert.equal(wsUrl, 'wss://data-stream.binance.vision/ws/btcusdt@kline_1h');
  assert.equal(await pg.evaluate(() => +rows.at(-1)[4]), 105, 'live Binance kline updates the last bar');
  assert.ok(bnUrls.some(u => /endTime=1699999999999/.test(u)), 'older history pages with endTime');
  assert.deepEqual(errs, []);
  await b3.close();
}

// ---- cloud sync: two separate browsers ("phone" and "computer") against a fake Firebase backend ----
const FAKE_FB = `window.firebase = window.firebase || (() => {
  const listeners = {}, authCb = []; let user = null;
  const snap = v => ({ metadata: { hasPendingWrites: false }, data: () => v ? JSON.parse(v) : undefined });
  window.__fbPush = (path, v) => (listeners[path] || []).forEach(cb => cb(snap(v)));
  const auth = () => ({ get currentUser() { return user; }, onAuthStateChanged(cb) { authCb.push(cb); cb(user); },
    signInWithPopup: async () => { user = { uid: 'u1', email: 'me@example.com', displayName: 'Steve T' }; authCb.forEach(c => c(user)); },
    signInWithRedirect() {}, getRedirectResult: async () => null, signOut: async () => { user = null; authCb.forEach(c => c(null)); } });
  auth.GoogleAuthProvider = function () {};
  const firestore = () => ({ collection: a => ({ doc: b => ({ collection: c => ({ doc: d => { const path = [a, b, c, d].join('/');
    return { set: data => window.__fbSet(path, JSON.stringify(data)),
      onSnapshot(cb) { (listeners[path] ||= []).push(cb); window.__fbGet(path).then(v => cb(snap(v))); return () => { listeners[path] = listeners[path].filter(x => x !== cb); }; } }; } }) }) }) });
  firestore.FieldValue = { serverTimestamp: () => 'ts' };
  return { initializeApp() {}, auth, firestore };
})();`;
const store = {}, pages = [];
const b2 = await chromium.launch();
async function device() {
  const ctx = await b2.newContext();
  await ctx.addInitScript(() => { window.FIREBASE_CONFIG = { projectId: 'test' }; });
  if (lib) await ctx.route('**/lightweight-charts*', r => r.fulfill({ body: readFileSync(lib), contentType: 'text/javascript' }));
  await ctx.route('https://www.gstatic.com/**', r => r.fulfill({ body: FAKE_FB, contentType: 'text/javascript' }));
  await ctx.route('https://www.okx.com/**', r => r.fulfill({ json: { code: '0', msg: '', data: /history/.test(r.request().url()) ? [] :
    [['1700003600000', '101', '103', '100', '102', '1', '1', '1', '1'], ['1700000000000', '100', '102', '99', '101', '1', '1', '1', '1']] } }));
  await ctx.route('https://data-api.binance.vision/**', r => r.fulfill({ json: [] }));
  await ctx.routeWebSocket(/okx/, () => {});
  await ctx.exposeBinding('__fbSet', async ({ page }, path, v) => { store[path] = v; for (const o of pages) if (o !== page) await o.evaluate(([a, b]) => window.__fbPush(a, b), [path, v]); });
  await ctx.exposeBinding('__fbGet', (_, path) => store[path] ?? null);
  const pg = await ctx.newPage(), errs = [];
  pg.on('pageerror', e => errs.push(e.message)); pg.on('dialog', d => d.accept());
  await pg.goto('file://' + new URL('index.html', import.meta.url).pathname);
  await pg.waitForFunction(() => /แท่ง/.test(document.getElementById('status').textContent) && window.firebase);
  pages.push(pg); pg.errs = errs;
  return pg;
}
const phone = await device(), computer = await device();
const line = (t, p) => ({ tool: 'trend', pts: [{ t, p }, { t: t + 3600, p: p + 1 }] });
assert.equal(await phone.textContent('#sync'), '☁ Login', 'login button shows when configured');
// the phone drew before ever logging in; first login uploads it
await phone.evaluate(l => { drawings = [l]; saveDrawings(); }, line(1700000000, 100));
await menuClick(phone, '#sync'); await phone.waitForTimeout(200);
assert.match(await phone.textContent('#sync'), /☁ Steve/);
assert.equal(JSON.parse(store['users/u1/drawings/BTC-USD']).items.length, 1, 'first login uploads this device\'s lines');
// the computer logs in and gets them
await menuClick(computer, '#sync'); await computer.waitForTimeout(200);
assert.deepEqual(await computer.evaluate(() => drawings), [line(1700000000, 100)], 'computer receives the phone\'s line');
// a change on the computer reaches the phone (writes are batched 500ms)
await computer.evaluate(l => { drawings.push(l); saveDrawings(); }, line(1700003600, 102));
await computer.waitForTimeout(800);
assert.equal(await phone.evaluate(() => drawings.length), 2, 'phone receives the computer\'s new line');
assert.equal(await phone.evaluate(() => JSON.parse(localStorage.getItem('draw:BTC-USD')).length), 2, 'and keeps it offline too');
// logout leaves local lines alone
await menuClick(computer, '#sync'); await computer.waitForTimeout(200);
assert.equal(await computer.textContent('#sync'), '☁ Login');
assert.equal(await computer.evaluate(() => drawings.length), 2);
assert.deepEqual([...phone.errs, ...computer.errs], []);
await b2.close();
console.log('ok');
