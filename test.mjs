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
await p.route('https://www.okx.com/**', r => r.fulfill({ json: { code: '0', msg: '', data: [
  ['1700003600000', '101', '103', '100', '102', '1', '1', '1', '1'],
  ['1700000000000', '100', '102', '99', '101', '1', '1', '1', '1'],
] } }));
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
assert.equal(data.length, 2);
assert.ok(data[0].time < data[1].time, 'oldest first');
assert.equal(data[1].close, 104, 'live update applied');
assert.deepEqual(errors, []);
await b.close();
console.log('ok');
