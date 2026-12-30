// Clicks through every feature at desktop (1440x900) and phone (Pixel 7) size with mocked OKX/Binance/WebSocket data.
// Usage: node walkthrough.cjs <abs path to index.html> <lightweight-charts.standalone.production.js> <screenshot dir>
const { chromium, devices } = require('playwright');
const fs = require('fs');
const [page_, lib, out] = process.argv.slice(2);
const NOW = Date.now(); // real clock, so the last bar is still open
const STEP = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '1H': 36e5, '4H': 144e5, '1Dutc': 864e5, '1Wutc': 6048e5 };
const BASE = { BTC: 90000, ETH: 3000, SOL: 140, XRP: 2.2, DOGE: 0.17 };
const START = Date.UTC(2020, 0, 1); // OKX index history start
function bar(sym, step, t) {
  const k = t / 864e5, p = BASE[sym] * (1 + 0.25 * Math.sin(k / 90) + 0.08 * Math.sin(k / 7) + 0.02 * Math.sin(t / step));
  const o = p, c = p * (1 + 0.01 * Math.sin(t / step * 1.7)), h = Math.max(o, c) * 1.005, l = Math.min(o, c) * 0.995;
  return [String(t), o.toFixed(6), h.toFixed(6), l.toFixed(6), c.toFixed(6), '1'];
}
function candles(u) {
  const sym = u.searchParams.get('instId').split('-')[0], b = u.searchParams.get('bar'), step = STEP[b], lim = +u.searchParams.get('limit') || 100;
  let end = Math.floor(NOW / step) * step;
  if (u.searchParams.get('after')) end = +u.searchParams.get('after') - step;
  const out = [];
  for (let t = end; out.length < lim && t >= START; t -= step) out.push(bar(sym, step, t)); // newest first
  return out;
}
const stats = { okx: 0, cc: 0, ws: 0 };
let wsRef = null;
async function setup(ctx) {
  await ctx.route('**/lightweight-charts*', r => r.fulfill({ body: fs.readFileSync(lib), contentType: 'text/javascript' }));
  await ctx.route('https://www.okx.com/**', r => { stats.okx++; r.fulfill({ json: { code: '0', msg: '', data: candles(new URL(r.request().url())) } }); });
  await ctx.route('https://data-api.binance.vision/**', r => { // older history before OKX's 2020 start, oldest first
    stats.cc++;
    const u = new URL(r.request().url()), step = { '1d': 864e5, '1w': 6048e5 }[u.searchParams.get('interval')] || 864e5;
    const end = +u.searchParams.get('endTime'), out = [];
    for (let t = Math.floor(end / step) * step; out.length < 1000 && t >= Date.UTC(2017, 7, 14); t -= step) { const b = bar('BTC', step, t); out.unshift([t, b[1], b[2], b[3], b[4]]); }
    r.fulfill({ json: out });
  });
  await ctx.routeWebSocket(/okx\.com/, ws => {
    stats.ws++; wsRef = ws; let timer, sub;
    ws.onMessage(m => {
      if (m === 'ping') return ws.send('pong');
      sub = JSON.parse(m).args[0];
      const step = STEP[sub.channel.replace(/^(index-)?candle/, '')], sym = sub.instId.split('-')[0];
      timer = setInterval(() => { const t = Math.floor(NOW / step) * step; const b = bar(sym, step, t); b[4] = (+b[4] * (1 + (Math.random() - .5) * .002)).toFixed(6); try { ws.send(JSON.stringify({ arg: sub, data: [b] })); } catch {} }, 300);
    });
    ws.onClose(() => clearInterval(timer));
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(...a);
const problems = [];
const check = (ok, msg) => { log((ok ? '  ok   ' : '  FAIL ') + msg); if (!ok) problems.push(msg); };

async function run(name, opts) {
  log(`\n== ${name} ==`);
  const b = await chromium.launch(), ctx = await b.newContext(opts);
  await ctx.route('https://api.frankfurter.dev/**', r => { // DXY: all rates 1 then EUR 0.5, within the asked from..to
    if (/v2/.test(r.request().url())) return r.fulfill({ json: [{ date: '1991-02-19', rate: 364 }, { date: '1991-02-25', rate: 360 }, { date: '1991-02-26', rate: 366 }], headers: { 'access-control-allow-origin': '*' } }); // gold before OKX
    const [, from, to] = new URL(r.request().url()).pathname.match(/v1\/([\d-]+)\.\.([\d-]*)/), one = { EUR: 1, JPY: 1, GBP: 1, CAD: 1, SEK: 1, CHF: 1 };
    const rates = Object.fromEntries(Object.entries({ '2026-01-05': one, '2026-01-06': { ...one, EUR: .5 } }).filter(([d]) => d >= from && (!to || d <= to)));
    r.fulfill({ json: { base: 'USD', rates }, headers: { 'access-control-allow-origin': '*' } }); });
  await ctx.addInitScript(() => { window.FIREBASE_CONFIG = null; });
  await setup(ctx);
  const p = await ctx.newPage(), errors = [];
  // header controls live in menus and timeframe buttons now: open the menu / press the button like a person would
  for (const k of ['click', 'check', 'uncheck']) { const f = p[k].bind(p); p[k] = async (s, ...a) => {
    const m = await p.evaluate(s => { const d = document.querySelector(s)?.closest('.menu'); if (d && !d.open) d.querySelector('summary').click(); return !!d; }, s);
    await f(s, ...a); if (m) await p.evaluate(() => closeMenus()); }; }
  const pick = p.selectOption.bind(p); p.selectOption = (s, v) => s === '#bar' ? p.click(`#tfs [data-v="${v}"]`) : pick(s, v);
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  p.on('dialog', d => d.type() === 'prompt' ? d.accept('แนวรับ') : d.accept());
  await p.goto('file://' + page_);
  await p.waitForFunction(() => /แท่ง/.test(document.getElementById('status').textContent));
  await sleep(1500);
  const st = () => p.textContent('#status');
  log('  status:', await st());
  const box = await p.locator('#chart').boundingBox();
  const W = await p.evaluate(() => chart.timeScale().width()), H = await p.evaluate(() => document.getElementById('chart').clientHeight - chart.timeScale().height());
  const at = (fx, fy) => ({ x: box.x + W * fx, y: box.y + H * fy * 0.7 }); // stay in the price area (RSI is the bottom 25%)
  const free = async () => { const q = await p.evaluate(([W, H, touch]) => {
      for (let fy = 0.1; fy < 0.7; fy += 0.04) for (let fx = 0.15; fx < 0.9; fx += 0.04) { const x = W * fx, y = H * fy; if (!hitTest(x, y, touch) && !hitTest(x - 120, y, touch)) return { x, y }; }
      return null; }, [W, H, !!opts.hasTouch]); return q && { x: box.x + q.x, y: box.y + q.y }; };
  const tap = async (fx, fy) => { const q = at(fx, fy); opts.hasTouch ? await p.touchscreen.tap(q.x, q.y) : await p.mouse.click(q.x, q.y); await sleep(120); };

  // header fits, no horizontal scroll
  const hs = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check(hs <= 0, `no horizontal page scroll (overflow ${hs}px)`);
  check(await p.evaluate(() => [...document.querySelectorAll('header label, header button')].every(e => e.offsetHeight < 42)), 'header labels and buttons stay on one line');
  const hh = await p.evaluate(() => [document.querySelector('header').offsetHeight, $('tfs').scrollWidth - $('tfs').clientWidth]);
  check(hh[0] <= (opts.hasTouch ? 92 : 52) && hh[1] <= 0, `header is ${opts.hasTouch ? 2 : 1} line(s), every timeframe visible (${hh})`);
  for (const m of [0, 1]) { // both menus open inside the screen, above the chart, and a tap outside closes them
    await p.locator('.menu summary').nth(m).click(); await sleep(100);
    if (m === 0) await p.screenshot({ path: `${out}/${name}-0-menu.png` });
    const r = await p.evaluate(m => { const d = document.querySelectorAll('.menu')[m].lastElementChild, b = d.getBoundingClientRect(), t = document.elementFromPoint(b.left + 20, b.bottom - 20); return b.left >= 0 && b.right <= innerWidth && d.contains(t); }, m);
    const o = at(.1, .9); opts.hasTouch ? await p.touchscreen.tap(o.x, o.y) : await p.mouse.click(o.x, o.y); await sleep(100);
    check(r && await p.evaluate(() => !document.querySelector('.menu[open]')), `menu ${m} opens on screen and closes on a tap outside`);
  }
  const ewh = () => p.evaluate(() => $('ewAuto').offsetHeight), e1 = await ewh(); await p.click('#ewAuto'); const e2 = await ewh(); await p.click('#ewAuto');
  check(e1 < 22 && e2 >= e1 && await ewh() === e1, `EW text is one line until tapped (${e1} → ${e2})`);
  check((await p.textContent('#ohlc')).startsWith('O '), 'OHLC legend shows latest bar');
  await sleep(1100);
  const cd = await p.evaluate(() => { const r = $('cd').getBoundingClientRect(), c = chartEl.getBoundingClientRect(); return { txt: $('cd').textContent, vis: !$('cd').hidden, left: r.left - c.left, axis: chart.timeScale().width(), y: r.top - c.top, py: series.priceToCoordinate(+rows.at(-1)[4]) }; });
  check(cd.vis && /^\d\d:\d\d(:\d\d)?$/.test(cd.txt) && Math.abs(cd.left - cd.axis) < 1 && cd.y > cd.py && cd.y - cd.py < 14, 'countdown under the price label: ' + JSON.stringify(cd));
  await p.screenshot({ path: `${out}/${name}-1-open.png` });

  // hover legend (desktop)
  if (!opts.hasTouch) { const q = at(0.5, 0.5); const before = await p.textContent('#ohlc'); await p.mouse.move(q.x, q.y); await sleep(200); check((await p.textContent('#ohlc')) !== before, 'OHLC legend follows the mouse'); }

  // every drawing tool
  const plan = { trend: [[.2, .3], [.6, .5]], ray: [[.3, .7], [.5, .6]], hline: [[.5, .2]], channel: [[.1, .6], [.4, .4], [.2, .8]],
                 ew5: [[.05, .9], [.12, .6], [.17, .75], [.27, .25], [.32, .4], [.4, .1]], ewabc: [[.45, .1], [.5, .5], [.55, .3], [.6, .8]],
                 ewtri: [[.62, .3], [.66, .7], [.7, .4], [.74, .62], [.78, .46], [.82, .56]], ewwxy: [[.84, .2], [.87, .6], [.9, .4], [.93, .8]],
                 ewwxyxz: [[.6, .9], [.64, .95], [.68, .88], [.72, .97], [.76, .9], [.8, .99]], fib: [[.86, .04], [.92, .1]], fibext: [[.12, .14], [.16, .06], [.2, .1]], ewdiag: [[.3, .95], [.34, .8], [.37, .88], [.41, .7], [.44, .84], [.48, .62]],
                 prange: [[.55, .55], [.6, .35]], drange: [[.62, .15], [.72, .2]], dprange: [[.75, .3], [.85, .5]], pos: [[.15, .5], [.2, .6], [.25, .25]] };
  for (const [tool, pts] of Object.entries(plan)) {
    await p.selectOption('#tool', tool);
    for (const [fx, fy] of pts) await tap(fx, fy);
  }
  const nd = await p.evaluate(() => drawings.length);
  check(nd === 16, `all 16 tools drew (${nd})`);
  check(await p.evaluate(() => !$('tool').querySelector('[value=abcd],[value=xabcd],[value=hs],[value=tri]')), 'only Elliott in the pattern group');
  check(await p.evaluate(() => $('tool').value === '' && !cv.classList.contains('on')), 'tool resets to none after drawing, chart pannable again');
  check(await p.evaluate(() => JSON.parse(localStorage.getItem('draw:BTC-USD')).length === 16), 'drawings saved for BTC-USD');

  // drag: a handle moves one point, a line moves the whole drawing, and the chart must not pan meanwhile
  const scr = async (i, k) => p.evaluate(([i, k]) => { const g = geom(drawings[i], barTimes(), chart.timeScale().width()); return g.q[k]; }, [i, k]);
  const range0 = await p.evaluate(() => chart.timeScale().getVisibleLogicalRange());
  const drag = async (from, to) => {
    const A = { x: box.x + from.x, y: box.y + from.y }, B = { x: box.x + to.x, y: box.y + to.y };
    if (!opts.hasTouch) { await p.mouse.move(A.x, A.y); await p.mouse.down(); await p.mouse.move(B.x, B.y, { steps: 6 }); await p.mouse.up(); }
    else { const c = await p.context().newCDPSession(p); const tp = q => [{ x: q.x, y: q.y, id: 1 }];
      await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp(A) });
      for (let s = 1; s <= 6; s++) await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: tp({ x: A.x + (B.x - A.x) * s / 6, y: A.y + (B.y - A.y) * s / 6 }) });
      await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
    await sleep(250);
  };
  if (opts.hasTouch) { // touch: a drag on an unselected line pans the chart and leaves the line alone
    const pts1 = await p.evaluate(() => JSON.stringify(drawings[1].pts)), u0 = await scr(1, 0), u1 = await scr(1, 1), um = { x: (u0.x + u1.x) / 2, y: (u0.y + u1.y) / 2 };
    await p.evaluate(() => { sel = 0; redraw(); });
    const rU = await p.evaluate(() => chart.timeScale().getVisibleLogicalRange());
    await drag(um, { x: um.x + 60, y: um.y });
    const rU2 = await p.evaluate(() => chart.timeScale().getVisibleLogicalRange());
    check(Math.abs(rU2.from - rU.from) > 0.5 && pts1 === await p.evaluate(() => JSON.stringify(drawings[1].pts)) && await p.evaluate(() => sel === 0), 'touch drag on an unselected line pans the chart and leaves the line alone'); // pixels may shift: the price scale autoscales after a pan
    await p.evaluate(r => chart.timeScale().setVisibleLogicalRange(r), rU); await sleep(200);
    // pinch with one finger on the selected line: the line must not move
    const s0 = await scr(0, 0), s1 = await scr(0, 1), sm = { x: box.x + (s0.x + s1.x) / 2, y: box.y + (s0.y + s1.y) / 2 };
    const c = await p.context().newCDPSession(p), two = d => [{ x: sm.x, y: sm.y, id: 1 }, { x: sm.x + 40 + d, y: sm.y + 40 + d, id: 2 }];
    await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: sm.x, y: sm.y, id: 1 }] });
    await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: two(0) });
    for (let d = 10; d <= 60; d += 10) await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: two(d) });
    await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(250);
    const pz = await p.evaluate(() => drawings[0].pts.map(q => q.t + ':' + q.p).join());
    await p.evaluate(r => chart.timeScale().setVisibleLogicalRange(r), rU); await sleep(200);
    const s0b = await scr(0, 0);
    check(Math.abs(s0b.x - s0.x) < 2 && Math.abs(s0b.y - s0.y) < 2 && pz === await p.evaluate(() => drawings[0].pts.map(q => q.t + ':' + q.p).join()), 'pinch starting on the selected line does not move it');
  }
  const t0 = await scr(0, 0), t1 = await scr(0, 1);
  await drag(t0, { x: t0.x + 40, y: t0.y + 30 }); // handle of trend line point 0
  const t0b = await scr(0, 0), t1b = await scr(0, 1);
  check(Math.abs(t0b.x - t0.x - 40) < 6 && Math.abs(t0b.y - t0.y - 30) < 6 && Math.abs(t1b.x - t1.x) < 2, `handle drag moves one point (${(t0b.x - t0.x).toFixed(0)},${(t0b.y - t0.y).toFixed(0)})`);
  const mid = { x: (t0b.x + t1b.x) / 2, y: (t0b.y + t1b.y) / 2 };
  await drag(mid, { x: mid.x - 50, y: mid.y + 20 }); // middle of the line
  const t0c = await scr(0, 0), t1c = await scr(0, 1);
  check(Math.abs(t0c.x - t0b.x + 50) < 6 && Math.abs(t1c.x - t1b.x + 50) < 6 && Math.abs(t1c.y - t1b.y - 20) < 6, 'line drag moves the whole drawing');
  const range1 = await p.evaluate(() => chart.timeScale().getVisibleLogicalRange());
  check(Math.abs(range1.from - range0.from) < 0.01, 'chart did not pan while dragging a drawing');
  check(await p.evaluate(() => JSON.parse(localStorage.getItem('draw:BTC-USD'))[0].pts[0].t === drawings[0].pts[0].t), 'moved drawing saved');
  check(await p.evaluate(() => sel === 0), 'dragged drawing is selected');
  await p.screenshot({ path: `${out}/${name}-2b-dragged.png` });
  // floating toolbar on the selected drawing
  await sleep(150);
  check(await p.isVisible('#dtb'), 'toolbar shows for the selected drawing');
  const tbb = await p.locator('#dtb').boundingBox();
  check(tbb.x >= box.x && tbb.x + tbb.width <= box.x + box.width + 1 && tbb.y >= box.y, `toolbar stays inside the chart (may cover the price axis on phones) (${tbb.x.toFixed(0)},${tbb.y.toFixed(0)} w${tbb.width.toFixed(0)})`);
  await p.locator('#dColor').evaluate(el => { el.value = '#ff9800'; el.dispatchEvent(new Event('input')); });
  await p.locator('#dTextColor').evaluate(el => { el.value = '#ffffff'; el.dispatchEvent(new Event('input')); });
  await p.selectOption('#dWidth', '3'); await p.selectOption('#dStyle', 'dash'); await p.click('#dText'); await sleep(150);
  const st0 = await p.evaluate(() => { const { color, textColor, width, style, text } = drawings[0]; return { color, textColor, width, style, text, sel }; });
  check(st0.color === '#ff9800' && st0.textColor === '#ffffff' && st0.width === 3 && st0.style === 'dash' && st0.text === 'แนวรับ' && st0.sel === 0, 'toolbar sets colour, text colour, width, style, text: ' + JSON.stringify(st0));
  check(await p.evaluate(() => JSON.parse(localStorage.getItem('draw:BTC-USD'))[0].style === 'dash'), 'style saved');
  await p.screenshot({ path: `${out}/${name}-2c-toolbar.png` });
  await p.click('#dLock'); await sleep(100);
  const lk0 = await scr(0, 0), lm = { x: (lk0.x + (await scr(0, 1)).x) / 2, y: (lk0.y + (await scr(0, 1)).y) / 2 };
  const rL = await p.evaluate(() => chart.timeScale().getVisibleLogicalRange());
  await drag(lm, { x: lm.x + 60, y: lm.y + 40 });
  const lk1 = await scr(0, 0), rL2 = await p.evaluate(() => chart.timeScale().getVisibleLogicalRange());
  check(Math.abs(lk1.x - lk0.x) < 2 && Math.abs(lk1.y - lk0.y) < 2 && Math.abs(rL2.from - rL.from) < 0.01, 'locked drawing does not move (and the chart does not pan)');
  check(await p.evaluate(() => sel === 0 && !$('dtb').hidden), 'locked drawing still selectable');
  await p.click('#dLock'); await sleep(100);
  check(await p.evaluate(() => !drawings[0].locked), 'unlock');
  // a line lying between a selected Fib's levels can still be tapped
  const inner = await p.evaluate(() => { const w = chart.timeScale().width(), T = barTimes(), f = drawings.findIndex(d => d.tool === 'fib');
    const t = T[Math.floor(T.length * 0.4)], t2 = T[Math.floor(T.length * 0.6)], [lo, hi] = [series.coordinateToPrice(400), series.coordinateToPrice(100)];
    drawings[f].pts = [{ t, p: lo }, { t: t2, p: hi }]; sel = f;
    const ys = geom(drawings[f], T, w).segs.filter(Boolean).map(sg => sg[0].y).filter(y => y > 100 && y < 400).sort((a, b) => a - b);
    let gap = 0, my = 0; for (let j = 1; j < ys.length; j++) if (ys[j] - ys[j - 1] > gap) { gap = ys[j] - ys[j - 1]; my = ys[j - 1] + 10; } // 10px from a level: inside a finger's reach of the Fib
    const pr = series.coordinateToPrice(my); drawings.push({ tool: 'trend', pts: [{ t, p: pr }, { t: t2, p: pr }] }); redraw();
    const q = geom(drawings.at(-1), T, w).q; return { x: (q[0].x + q[1].x) / 2, y: q[0].y, n: drawings.length - 1, f, gap };
  });
  if (opts.hasTouch) await p.touchscreen.tap(box.x + inner.x, box.y + inner.y); else await p.mouse.click(box.x + inner.x, box.y + inner.y); await sleep(150);
  check(await p.evaluate(n => sel === n, inner.n), `line 10px from a selected Fib level can be tapped (gap ${inner.gap.toFixed(0)}px)`);
  await p.screenshot({ path: `${out}/${name}-2d-inside-fib.png` });
  await p.evaluate(n => { drawings.splice(n, 1); sel = 0; saveDrawings(); redraw(); }, inner.n);
  // click empty space deselects and hides the toolbar
  const em = await free(); if (opts.hasTouch) await p.touchscreen.tap(em.x, em.y); else await p.mouse.click(em.x, em.y); await sleep(150);
  check(await p.evaluate(() => sel === -1) && !(await p.isVisible('#dtb')), 'tap on empty chart deselects and the toolbar disappears');
  // reselect by tapping the line, then delete just that one with the toolbar's bin
  // a spot on the trend line that no other drawing overlaps (what a person would tap)
  const spot = await p.evaluate(touch => { const [a, b] = geom(drawings[0], barTimes(), chart.timeScale().width()).q;
    for (let u = 0.05; u < 1; u += 0.05) { const x = a.x + (b.x - a.x) * u, y = a.y + (b.y - a.y) * u, h = hitTest(x, y, touch); if (h && h.i === 0) return { x, y }; } return null; }, !!opts.hasTouch);
  check(!!spot, 'trend line has a free spot to tap');
  const rm = { x: box.x + spot.x, y: box.y + spot.y };
  if (opts.hasTouch) await p.touchscreen.tap(rm.x, rm.y); else await p.mouse.click(rm.x, rm.y); await sleep(150);
  check(await p.evaluate(() => sel === 0), 'tapping a line selects it');
  await p.click('#dDel'); await sleep(100);
  check(await p.evaluate(() => drawings.length === 15 && sel === -1 && drawings[0].tool === 'ray' && $('dtb').hidden), 'toolbar bin deletes only the selected drawing');
  // empty-area drag still pans the chart
  const e0 = await free();
  await drag({ x: e0.x - box.x, y: e0.y - box.y }, { x: e0.x - box.x - 120, y: e0.y - box.y });
  const range2 = await p.evaluate(() => chart.timeScale().getVisibleLogicalRange());
  check(Math.abs(range2.from - range1.from) > 1, 'dragging empty chart still pans');

  // copy / paste / duplicate and tool shortcuts
  const n0 = await p.evaluate(() => { sel = 0; redraw(); return drawings.length; });
  const step = await p.evaluate(() => 5 * BAR_MS[cur.bar] / 1000);
  if (!opts.hasTouch) {
    await p.keyboard.press('Control+c'); await p.keyboard.press('Control+v'); await sleep(100);
    const pv = await p.evaluate(() => [drawings.length, drawings.at(-1).tool, drawings.at(-1).pts[0].t - drawings[0].pts[0].t, sel]);
    check(pv[0] === n0 + 1 && pv[1] === 'ray' && Math.abs(pv[2] - step) < 1e-6 && pv[3] === n0, 'Ctrl+C / Ctrl+V pastes a copy 5 bars right, selected: ' + pv);
    await p.keyboard.press('Control+d'); await sleep(100);
    check(await p.evaluate(() => drawings.length) === n0 + 2, 'Ctrl+D duplicates');
    await p.keyboard.press('Alt+t'); check(await p.evaluate(() => pending?.tool === 'trend' && $('tool').value === 'trend'), 'Alt+T picks Trend line');
    await p.keyboard.press('Alt+d'); check(await p.evaluate(() => pending?.tool === 'ewdiag'), 'Alt+D picks Diagonal');
    await p.keyboard.press('Escape');
    for (let i = 0; i < 2; i++) await p.keyboard.press('Control+z');
  } else {
    await p.click('#dCopy'); await sleep(100);
    check(await p.evaluate(() => drawings.length) === n0 + 1, 'toolbar ⧉ duplicates on phone');
    await p.click('#undo');
  }
  check(await p.evaluate(() => drawings.length) === n0, 'undo removes the pasted copies');
  // close-price rule toggle: only on Elliott impulse/diagonal
  await p.evaluate(() => { sel = 0; redraw(); }); await sleep(100);
  check(await p.evaluate(() => $('dClose').hidden), 'ราคาปิด button hidden for a ray');
  await p.evaluate(() => { sel = drawings.findIndex(d => d.tool === 'ew5'); redraw(); }); await sleep(100);
  check(await p.isVisible('#dClose'), 'ราคาปิด button shown for Impulse');
  await p.click('#dClose'); await sleep(100);
  check(await p.evaluate(() => drawings[sel].byClose === true && JSON.parse(localStorage.getItem('draw:BTC-USD'))[sel].byClose === true), 'ราคาปิด turns on and is saved');
  await p.click('#dClose'); await sleep(100);
  check(await p.evaluate(() => !drawings[sel].byClose), 'ราคาปิด turns off');
  await p.evaluate(() => { sel = -1; redraw(); });
  // RSI: own pane with a 0-100 axis
  const rp = await p.evaluate(() => [chart.panes().length, rsiLine.priceScale().getVisibleRange()]);
  check(rp[0] === 2 && rp[1].from <= 0.01 && rp[1].to >= 99.99, 'RSI pane axis spans 0-100: ' + JSON.stringify(rp));
  await p.screenshot({ path: `${out}/${name}-2-drawn.png` });

  // drawings follow a pan
  const x0 = await p.evaluate(() => timeToX(drawings[0].pts[0].t, barTimes()));
  const a = await free();
  if (opts.hasTouch) { await p.evaluate(() => chart.timeScale().scrollToPosition(-20, false)); }
  else { await p.mouse.move(a.x, a.y); await p.mouse.down(); await p.mouse.move(a.x - 150, a.y, { steps: 5 }); await p.mouse.up(); }
  await sleep(300);
  const x1 = await p.evaluate(() => timeToX(drawings[0].pts[0].t, barTimes()));
  check(Math.abs(x1 - x0) > 20, `trend line moved with the pan (${x0?.toFixed(0)} -> ${x1?.toFixed(0)})`);
  await p.screenshot({ path: `${out}/${name}-3-panned.png` });

  // undo / escape
  if (!opts.hasTouch) {
    await p.keyboard.press('Control+z'); await sleep(100);
    check(await p.evaluate(() => drawings.length) === 14, 'Ctrl+Z removes the last drawing');
    await p.selectOption('#tool', 'trend'); await tap(.3, .3); await p.keyboard.press('Escape'); await sleep(100);
    check(await p.evaluate(() => !pending && drawings.length === 14), 'Esc cancels a half-drawn line');
  } else { await p.click('#undo'); check(await p.evaluate(() => drawings.length) === 14, 'undo button removes the last drawing'); }

  // timeframe switch keeps drawings, at the same time/price
  const tp = await p.evaluate(() => drawings[0].pts[0]);
  await p.selectOption('#bar', '4H'); await p.waitForFunction(() => /แท่ง/.test($('status').textContent) && cur.bar === '4H'); await sleep(800);
  check(await p.evaluate(() => drawings.length) === 14, 'drawings kept on 4H');
  await sleep(1100); check(/^\d\d:\d\d:\d\d$/.test(await p.textContent('#cd')) || Date.now() % (4 * 3600e3) > 3 * 3600e3, '4H countdown shows hours (mm:ss in the bar\'s last hour): ' + await p.textContent('#cd'));
  const tp2 = await p.evaluate(() => drawings[0].pts[0]);
  check(tp.t === tp2.t && tp.p === tp2.p, 'drawing anchor unchanged by timeframe');
  await p.screenshot({ path: `${out}/${name}-4-4h.png` });

  // DOGE: own (empty) drawings, small-price precision, fresh zoom
  await p.selectOption('#sym', 'DOGE-USD'); await p.waitForFunction(() => cur.instId === 'DOGE-USD' && /แท่ง/.test($('status').textContent)); await sleep(800);
  check(await p.evaluate(() => drawings.length) === 0, 'DOGE has its own drawings (none)');
  check(await p.evaluate(() => series.options().priceFormat.precision) === 5, 'DOGE price axis uses 5 decimals');
  await p.screenshot({ path: `${out}/${name}-5-doge.png` });
  await p.selectOption('#sym', 'BTC-USD'); await p.waitForFunction(() => cur.instId === 'BTC-USD' && /แท่ง/.test($('status').textContent)); await sleep(500);
  check(await p.evaluate(() => drawings.length) === 14, 'BTC drawings come back');

  // All history, then a dropped socket must not throw it away
  await p.click('#all');
  await p.waitForFunction(() => /ครบทั้งหมด/.test($('status').textContent), null, { timeout: 60000 });
  await sleep(500); // fitContent runs after the last page
  const n1 = await p.evaluate(() => rows.length), first = await p.evaluate(() => new Date(+rows[0][0]).toISOString().slice(0, 10));
  log('  all history:', n1, 'bars from', first, '| status:', await st());
  check(first < '2020-01-01', 'All reaches before 2020 via Binance');
  const vis = await p.evaluate(() => chart.timeScale().getVisibleLogicalRange());
  check(vis.from <= n1 * 0.02 && vis.to >= n1 - 2, `All zooms out to ≥98% of history (bars ${vis.from.toFixed(0)}-${vis.to.toFixed(0)} of ${n1})`);
  await p.screenshot({ path: `${out}/${name}-6-all.png` });
  const wsBefore = stats.ws;
  await wsRef.close(); await sleep(4500);
  const n2 = await p.evaluate(() => rows.length);
  check(stats.ws > wsBefore, 'socket reconnected');
  check(n2 >= n1, `history kept after reconnect (${n1} -> ${n2})`);

  // toggles
  await p.check('#log'); await p.uncheck('#rsiOn'); await p.uncheck('#emaOn'); await sleep(300);
  check(await p.evaluate(() => chart.priceScale('right').options().mode) === 1, 'log scale on');
  check(await p.evaluate(() => !rsiLine && chart.panes().length === 1 && $('rsiVal').hidden && $('emaKey').hidden), 'RSI pane removed, EMA hidden, with their labels');
  check(!(await p.isVisible('#emaKey')) && !(await p.isVisible('#rsiVal')), 'EMA/RSI labels really gone from the screen');
  await p.screenshot({ path: `${out}/${name}-7-toggles.png` });
  await p.uncheck('#log'); await p.check('#rsiOn'); await p.check('#emaOn');

  // import drawings pasted as JSON (dates are UTC days)
  const nImp = await p.evaluate(() => drawings.length);
  p.removeAllListeners('dialog');
  p.once('dialog', d => d.accept(JSON.stringify([{ tool: 'trend', pts: [{ t: '2026-01-01', p: 50000 }, { t: '2026-02-01', p: 60000 }], color: '#ff9800' }, { tool: 'fib', pts: [{ t: 1 }] }])));
  await p.click('#impDraw'); await sleep(200);
  const im = await p.evaluate(() => drawings.at(-1));
  check(await p.evaluate(() => drawings.length) === nImp + 1 && im.pts[0].t === Date.UTC(2026, 0, 1) / 1000 - new Date(Date.UTC(2026, 0, 1)).getTimezoneOffset() * 60 && im.pts[1].p === 60000 && im.color === '#ff9800', 'นำเข้าเส้น adds valid drawings, skips broken ones');
  let msg = ''; const bad = d => d.type() === 'prompt' ? d.accept('{oops') : (msg = d.message(), p.off('dialog', bad), d.accept()); p.on('dialog', bad);
  await p.click('#impDraw'); await sleep(200);
  check(/นำเข้าเส้นไม่ได้/.test(msg) && await p.evaluate(() => drawings.length) === nImp + 1, 'bad JSON shows an error and adds nothing');
  p.on('dialog', d => d.type() === 'prompt' ? d.accept('แนวรับ') : d.accept());
  // clear all (confirm auto-accepted)
  await p.click('#clear'); await sleep(100);
  check(await p.evaluate(() => drawings.length) === 0, 'ลบเส้น clears after confirm');

  if (!opts.hasTouch) {
    await p.selectOption('#bar', '1Dutc'); await p.waitForFunction(() => cur.bar === '1Dutc' && /แท่ง/.test($('status').textContent)); await sleep(600);
    await p.evaluate(() => { const T = barTimes(), n = T.length; drawings = [{ tool: 'fib', pts: [{ t: T[n - 60], p: Math.max(...rows.slice(-60).map(r => +r[2])) }, { t: T[n - 20], p: Math.min(...rows.slice(-60).map(r => +r[3])) }] }]; sel = -1; redraw(); });
    await sleep(300); await p.screenshot({ path: `${out}/${name}-8-fib.png` });
    const fe = await p.evaluate(() => { const T = barTimes(), n = T.length, lo = Math.min(...rows.slice(-90, -60).map(r => +r[3])), hi = Math.max(...rows.slice(-60, -35).map(r => +r[2])), pb = Math.min(...rows.slice(-35, -20).map(r => +r[3]));
      drawings = [{ tool: 'fibext', pts: [{ t: T[n - 80], p: lo }, { t: T[n - 45], p: hi }, { t: T[n - 25], p: pb }] }]; redraw(); return fibExtLevels(lo, hi, pb).find(f => f.lv === 1).price - (pb + hi - lo); });
    check(Math.abs(fe) < 1e-6, 'extension 100% = C + (B - A)');
    await sleep(300); await p.screenshot({ path: `${out}/${name}-9-fibext.png` });
    const hit = await p.evaluate(() => { const g = geom(drawings[0], barTimes(), chart.timeScale().width()); const [a, b] = g.segs[5]; return hitTest((a.x + b.x) / 2, a.y); });
    check(hit && hit.i === 0, 'clicking a fib level line selects the fib');
  }
  // Claude's count: one line, its own drawing on its timeframe instead of the automatic one, a warning past the invalidation, never saved
  const own = await p.evaluate(() => JSON.stringify(drawings));
  await p.evaluate(() => { const L = +rows.at(-1)[4], t = k => new Date(+rows.at(-k)[0]).toISOString();
    ai = { updated: new Date().toISOString(), record: { settled: 4, hits: 3, expected: 1.8, open: 1 }, counts: { [cur.instId]: { line: 'กำลังทำคลื่น (3) ขาขึ้น ต้องผ่านยอดเดิมก่อน ' + '<b>x</b>'.repeat(4), detail: 'ขึ้น 5 ลง 3', confirm: L * 1.1, invalid: L * .9, drawings: { [tfName(cur.bar)]: [{ tool: 'ewabc', pts: [[60, 1.02], [45, .97], [30, 1], [15, .95]].map(([k, m]) => ({ t: t(k), p: L * m })) }] } } } }; redraw(); });
  await sleep(200); await p.screenshot({ path: `${out}/${name}-11-claude.png` });
  const cl = () => p.evaluate(() => ({ h: $('aiNote').offsetHeight, txt: $('aiNote').textContent, tags: $('aiNote').children.length, ew: $('ewAuto').hidden }));
  const c1 = await cl(); await p.click('#aiNote'); const c2 = await cl(); await p.click('#aiNote');
  await p.evaluate(() => { ai.counts[cur.instId].invalid = +rows.at(-1)[4] * 1.01; redraw(); }); await sleep(150); const c3 = await cl();
  check(c1.h < 22 && c2.h > 40 && /3\/4/.test(c1.txt) && c1.tags === 0 && c1.ew && !/⚠/.test(c1.txt) && /⚠ ราคาผ่านจุดผิด/.test(c3.txt) && await p.evaluate(o => JSON.stringify(drawings) === o, own), `Claude's count: one line, opens on a tap, warns, not saved (${c1.h} → ${c2.h})`);
  await p.click('#aiOn'); await sleep(150);
  check((await p.evaluate(() => $('aiNote').hidden && !$('ewAuto').hidden)) && /BTC-USD|DXY|DOGE/.test(await p.evaluate(() => askText())), 'Claude box turns it off and the automatic count returns');
  await p.click('#aiOn');
  const zo = await p.evaluate(async () => { const c = ai.counts[cur.instId], was = cur.bar; c.drawings = { '1W': [{ tool: 'ew5', pts: [], text: 'W' }], '1D': [{ tool: 'ewabc', pts: [], text: 'D' }] }; cur.bar = '1Dutc';
    const at = async n => { chart.timeScale().setVisibleLogicalRange({ from: 0, to: n }); await sleep(120); return aiLines()[0].text; }; const r = [await at(200), await at(1500)]; cur.bar = was; return r.join(); });
  check(zo === 'D,W', "1D shows Claude's daily waves, and the weekly ones when zoomed far out: " + zo);
  await p.evaluate(() => { ai = null; redraw(); });
  // Long / Short: side from the stop, R:R from the target
  const pi = await p.evaluate(() => [posInfo([100, 90, 130]), posInfo([100, 110, 80]), posInfo([100, 90, 95])].map(x => x.side + ' ' + x.rr));
  check(pi.join() === 'Long 3,Short 2,Long -0.5', 'Long/Short side and R:R ' + pi);
  // MACD pane: MACD = EMA12 - EMA26, histogram = MACD - signal, still right with RSI toggled around it
  await p.check('#macdOn'); await p.uncheck('#rsiOn'); await p.check('#rsiOn'); await sleep(300);
  const mc = await p.evaluate(() => { const c = rows.map(r => +r[4]), [h, m, s] = macdS.map(x => x.data().at(-1).value); return { panes: chart.panes().length, own: macdS[1].getPane().paneIndex(), rsi: rsiLine.getPane().paneIndex(), e1: m - (ema(c, 12).at(-1) - ema(c, 26).at(-1)), e2: h - (m - s), txt: $('macdVal').textContent }; });
  check(mc.panes === 3 && mc.rsi === 1 && mc.own === 2 && Math.abs(mc.e1) < 1e-6 && Math.abs(mc.e2) < 1e-6 && /^MACD 12 26 9/.test(mc.txt), 'MACD in its own pane under RSI ' + JSON.stringify(mc));
  await p.screenshot({ path: `${out}/${name}-10-macd.png` });
  await p.uncheck('#macdOn'); await sleep(200);
  check(await p.evaluate(() => chart.panes().length === 2 && !macdS && $('macdVal').hidden), 'MACD pane goes away');
  // magnet: a tap just above a wick lands on its high; far from the candles stays free; off = free
  await p.click('#magnet');
  const mg = await p.evaluate(touch => { const i = rows.length - 12, x = timeToX(toCandle(rows[i]).time, barTimes()), n = Math.floor((touch ? 12 : 4) / chart.timeScale().options().barSpacing), hi = Math.max(...rows.slice(i - n, i + n + 1).map(r => +r[2]));
    const y = series.priceToCoordinate(hi) - 6, on = snap(x, y, touch), far = snap(x, series.priceToCoordinate(hi) - 200, touch); return { ok: on?.p === hi && far === null, on, hi }; }, !!opts.hasTouch);
  await p.click('#magnet');
  check(mg.ok && await p.evaluate(() => snap(100, 100, true) === null && !$('magnet').classList.contains('on')), 'magnet snaps to the wick, only nearby, only when on ' + JSON.stringify(mg));
  // automatic Elliott count: rules and Fibo scoring on textbook waves, and one line in the legend
  const ewt = await p.evaluate(() => [ewFit([100, 200, 138.2, 300, 238, 340])?.tool, ewFit([100, 200, 90, 300, 238, 340]), ewFit([100, 200, 150, 400, 180, 330]), // 2 below 0; 4 into 1
    ewFit([100, 60, 85, 45])?.tool, ewFit([100, 60, 85, 70]), ewFit([100, 200, 138.2, 300, 238])?.tool, ewFit([100, 60, 85, 69.5, 79.2, 73.3])?.tool, ewFit([100, 60, 85, 55, 79.2, 73.3])?.tool, !$('ewAuto').hidden && /^EW: /.test($('ewAuto').textContent)]);
  check(ewt[0] === 'ew5' && ewt[1] === null && ewt[2] === null && ewt[3] === 'ewabc' && ewt[4] === null && ewt[5] === 'ew5' && ewt[6] === 'ewtri' && ewt[7] !== 'ewtri' && ewt[8], 'auto EW: impulse/ABC rules and legend ' + JSON.stringify(ewt));
  await p.click('#ewOn'); await sleep(100);
  check(await p.evaluate(() => $('ewAuto').hidden && !ewAuto()), 'auto EW turns off'); await p.click('#ewOn');
  if (!opts.hasTouch) { // W-X-Y: W and Y each split into 3 legs one size down
    const wxy = await p.evaluate(() => { const piv = [100, 75, 87.5, 60, 80, 60, 70, 40], keep = rows; rows = [];
      piv.slice(1).forEach((b, k) => { const a = piv[k]; for (let s = 1; s <= 10; s++) { const c = a + (b - a) * s / 10, o = rows.length ? +rows.at(-1)[4] : a; rows.push([String(Date.UTC(2026, 0, 1) + rows.length * 864e5), o, Math.max(o, c), Math.min(o, c), c]); } });
      ewKey = ''; const r = ewAuto(); rows = keep; ewKey = ''; return r && [r.tool, r.w.map(q => q.p).join()]; });
    check(wxy && wxy[0] === 'ewwxy' && wxy[1] === '100,60,80,40', 'auto EW reads a double zigzag as W-X-Y ' + JSON.stringify(wxy));
    const zz = await p.evaluate(() => { const piv = [100, 80, 90, 64, 72, 50, 75, 55, 65, 25], keep = rows; rows = [];
      piv.slice(1).forEach((b, k) => { const a = piv[k]; for (let s = 1; s <= 10; s++) { const c = a + (b - a) * s / 10, o = rows.length ? +rows.at(-1)[4] : a; rows.push([String(Date.UTC(2026, 0, 1) + rows.length * 864e5), o, Math.max(o, c), Math.min(o, c), c]); } });
      ewKey = ''; const r = ewAuto(); rows = keep; ewKey = ''; return r && [r.tool, r.w.map(q => q.p).join()]; });
    check(zz && zz[0] === 'ewabc', 'auto EW keeps a zigzag whose A splits into 5 as A-B-C ' + JSON.stringify(zz));
  }
  if (!opts.hasTouch) { // DXY from ECB rates: daily only, ICE formula, no live socket
    await p.selectOption('#bar', '1H'); await p.selectOption('#sym', 'DXY'); await p.waitForFunction(() => /DXY \(ECB\) · \d+ แท่ง/.test($('status').textContent));
    const dx = await p.evaluate(() => ({ bar: $('bar').value, n: rows.length, o: +rows[1][1], c: +rows[1][4], ws }));
    check(dx.bar === '1Dutc' && dx.n === 2 && Math.abs(dx.o - 50.14348112) < 1e-9 && Math.abs(dx.c - 50.14348112 * .5 ** .576) < 1e-9 && !dx.ws, 'DXY: forced to 1D, ICE formula, open = previous close ' + JSON.stringify(dx));
    await p.selectOption('#sym', 'XAU-USD'); await p.waitForFunction(() => /XAU-USD · \d+ แท่ง/.test($('status').textContent));
    const au = await p.evaluate(async () => { const b = cur.bar; cur.bar = '1Wutc'; const w = await gold(Date.parse('2025-10-27')); cur.bar = '4H'; const h4 = await gold(Date.parse('2025-10-27')); cur.bar = b;
      histBn = true; const old = await older(+rows[0][0]); histBn = false; return { w: w.map(r => r.slice(1).join()).join(' '), h4: h4.length, old: old.length, bn: bnSym(), live: !!ws }; });
    check(au.w === '364,364,364,364 364,366,360,366' && !au.h4 && au.old === 3 && au.bn === 'PAXGUSDT' && au.live, 'gold: live index, older daily prices joined into weeks, none on 4H ' + JSON.stringify(au));
    await p.selectOption('#sym', 'BTC-USD'); await p.waitForFunction(() => /BTC-USD · \d+ แท่ง/.test($('status').textContent));
  }
  check(errors.length === 0, 'no page/console errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
  await b.close();
}

(async () => {
  const only = process.argv[5]; // optional: desktop | phone, to run the two side by side
  if (only !== 'phone') await run('desktop', { viewport: { width: 1440, height: 900 } });
  if (only !== 'desktop') await run('phone', { ...devices['Pixel 7'] });
  log('\nrequests:', JSON.stringify(stats));
  log(problems.length ? `\n${problems.length} PROBLEM(S):\n- ` + problems.join('\n- ') : '\nALL CHECKS PASSED');
  process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
