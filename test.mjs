// Run: node test.mjs [path/to/lightweight-charts.standalone.production.js]
// Mocks OKX REST + WebSocket so it runs offline. Without a lib path the CDN is used.
import { createRequire } from 'module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { readFileSync } from 'fs';
import assert from 'assert';

const lib = process.argv[2];
const b = await chromium.launch();
const p = await b.newPage();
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

// "All" switches to daily, pages back through history-candles until empty
await p.click('#all');
await p.waitForFunction(() => document.getElementById('status').textContent.includes('ครบทั้งหมด'));
assert.equal(await p.inputValue('#bar'), '1Dutc');
const all = await p.evaluate(() => series.data().map(d => d.close));
assert.deepEqual(all.slice(0, 3), [98, 99, 101], 'older bars prepended in order');
assert.equal(all.length, 4);
assert.ok(historyCalls >= 2, 'kept paging until empty');

// Index symbols use the index endpoints and channel
const seen = [];
p.on('request', r => r.url().includes('okx.com') && seen.push(new URL(r.url()).pathname));
await p.fill('#sym', 'BTC-USD'); await p.dispatchEvent('#sym', 'change');
await p.waitForFunction(() => document.getElementById('status').textContent.startsWith('BTC-USD ·'));
assert.ok(seen.includes('/api/v5/market/index-candles'), 'index uses index-candles: ' + seen);

// Index + All: once OKX's index history runs out, older daily bars come from CryptoCompare
await p.route('https://min-api.cryptocompare.com/**', r => r.fulfill({ json: { Response: 'Success', Data: { Data: [
  { time: 1279324800, open: 0, high: 0, low: 0, close: 0 },               // pre-trading zero rows are dropped
  { time: 1279411200, open: 0.05, high: 0.09, low: 0.04, close: 0.08 },
  { time: 1700000000, open: 1, high: 1, low: 1, close: 1 },               // overlaps OKX data, dropped
] } } }));
await p.click('#all');
await p.waitForFunction(() => document.getElementById('status').textContent.includes('ครบทั้งหมด'));
const idx = await p.evaluate(() => series.data());
assert.equal(idx[0].close, 0.08, '2010 bar from CryptoCompare comes first');
assert.ok(idx.every((d, i) => !i || idx[i - 1].time < d.time), 'still strictly ordered');
assert.deepEqual(errors, []);
await b.close();
console.log('ok');
