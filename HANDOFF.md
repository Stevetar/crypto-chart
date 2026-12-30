# Handoff: crypto-chart

A TradingView-style BTC/crypto chart in one static page. The owner uses it daily on an Android phone (Samsung Internet) and a desktop. Talk to them in Thai, and keep the UI text in Thai.

- **Live:** https://stevetar.github.io/crypto-chart/ (GitHub Pages, deploys from `main` about 1–2 minutes after a push; a `?v=N` query busts the phone's cache)
- **Repo:** `Stevetar/crypto-chart`. Work on `main`: the owner asked for this repo to deploy straight from it.
- The older `Stevetar/desktop-tutorial` repo is retired: it is linked to the owner's GitHub Desktop, so leave it alone.

## Files
| File | What |
|---|---|
| `index.html` | Everything: HTML, CSS, JS (~780 lines). No build step. |
| `test.mjs` | Unit and integration checks in Playwright. Mocks every network call. |
| `walkthrough.cjs` | Clicks through every feature at desktop and phone size and saves screenshots (~85 checks; "4H countdown shows hours" fails in the last hour of a 4H bar, a timing flake). |
| `firestore.rules` | Rules deployed in the Firebase console (each user reads and writes only `users/{uid}/…`). |
| `trades-example.csv` | Example layout for trade import. |

## Libraries (loaded from CDNs, exact versions)
- lightweight-charts **5.2.1** from unpkg. v5 gives RSI its own pane; markers go through `createSeriesMarkers`.
- SheetJS **0.18.5** from cdnjs, loaded lazily on first import or sheet link.
- Firebase compat **11.10.0** from gstatic (app, auth, firestore), loaded at startup.

## Features (all working and tested)
**Header (two lines on a phone, one on a desktop)**
- Line 1: coin and timeframe buttons (`#tfs`, built from the hidden `#bar` select, which stays the source of truth). Line 2: draw, undo, 🧲, delete, and two menus.
- **ƒx** holds the display ticks (RSI, MACD, EMA, auto EW, trade arrows, Log, clean theme, lines per timeframe). **⋯** holds load-all, imports, Google Sheet and login. Both are `<details class="menu">`; a tap outside or Esc closes them.
- The status text sits on the EMA line of the legend. The auto-EW text is one line until tapped.

**Data and indicators**
- **Prices:** OKX USD index first (`BTC/ETH/SOL/XRP/DOGE-USD`, TF 1m–1W), live over WebSocket, reconnects and back-fills missed bars.
- **Fallback:** if OKX is unreachable (Thai mobile networks block it), the page switches to Binance `XXXUSDT` on `data-api.binance.vision` / `data-stream.binance.vision`, and the status shows "(Binance …)".
- **XAU-USD (gold):** OKX's index, live, all timeframes, starting 31 Oct 2025. Older 1D/1W bars come from Frankfurter v2 (`base=XAU`, one price a day since 1991, so those bars have no real high/low; monthly averages differ 0.3% on average from another gold series, up to 3% in 2000). 4H and below start in Oct 2025. Where OKX is blocked it falls back to Binance `PAXGUSDT`, a gold-backed token. Trades without a symbol column are not drawn on gold.
- **DXY:** computed in the page from ECB reference rates (`api.frankfurter.dev`, free, no key, CORS `*`) with ICE's formula (EUR .576, JPY .136, GBP .119, CAD .091, SEK .042, CHF .036). One fixing a day, so 1D/1W only (intraday is forced to 1D), open = previous close, no live socket. History from 1999. Values sit a little off ICE's close because ECB fixes at 14:15 CET.
- **History:** scrolling left pages older bars; **ทั้งหมด** pages to the start on 1D. History before OKX's index (~2020) continues from Binance (2017+). CryptoCompare was removed because it now requires an API key.
- **Indicators:** RSI 14 in its own pane (0–100 axis, 30/70); MACD 12/26/9 in a pane under it (off by default, remembered); EMA 20/50/100/200; Log scale; OHLC legend; candle countdown under the price label.

**Drawing tools** (anchored to time + price, saved per coin in localStorage, synced to Firestore when logged in)
- **Long / Short (`pos`):** 3 taps: entry, SL, TP. The stop's side of the entry decides Long or Short; the labels show R:R and % to each level.
- **Magnet (🧲, off by default, remembered):** a placed or dragged point takes the O/H/L/C of the nearest bar, or the highest high / lowest low within a finger's width (12px touch, 4px mouse). Beyond 40px (20px mouse) it stays free, e.g. for targets.
- **Tools:** ช่วงราคา / ช่วงเวลา / ช่วงราคา+เวลา (measurers: shaded box, arrows, label with change, %, bars and time), Trend, Ray, Horizontal, Parallel channel, Fib Retracement (the owner's 14 levels 0…200%), Fib Extension (trend-based, A-B-C)
- **Elliott:** Impulse 12345 (warns on broken hard rules), Diagonal 12345 (allows 4 overlapping 1, labels Expanding/Contracting), ABC, ABCDE, WXY, WXYXZ
- **Editing:** select, drag a handle or the whole line, floating toolbar (colour, text, width, style, lock, duplicate, delete, "ปิด" = check Elliott rules on bar closes)
- **นำเข้าเส้น:** paste a JSON array of drawings (`{tool, pts:[{t:'YYYY-MM-DD' (UTC day) or chart time, p}], color, text…}`); valid ones are added to the current coin and synced.
- **Control from a script (`window.cc`):** for an agent driving the page in the owner's Chrome. `await cc.go('ETH-USD','4H')` switches coin/TF, `cc.draw([...])` adds drawings in the import format (ISO times like `2026-12-05T12:00:00Z` work for intraday points), `cc.view(from, to)` zooms to a time range, plus `cc.list()`, `cc.remove(i)`, `cc.clear()`, `cc.state()`.
- **Timeframe per line:** a line drawn or imported on a timeframe saves `tf` (bar value, e.g. `4H`, `1Wutc`) and shows only there; lines without `tf` (older ones) show on every timeframe. **เส้น: กรอบนี้/ทุกกรอบ** in the header shows all; the floating toolbar's **เฉพาะ …/ทุกกรอบ** button pins or unpins a line. Import accepts `tf: '4H' | '1D' | '1W' | 'all'` per drawing (default: the current timeframe). Undo removes the last line you can see.
- **คลีน theme** (default on, saved): EMA 50/200 only, no grid, smaller wave circles and labels, faint Fib levels.
- **ซื้อขาย box** (saved in localStorage `tradesOn`): hides or shows the buy/sell arrows from the imported trades.
- **Off-bar points:** lightweight-charts 5.2.1 `logicalToCoordinate` returns 0 for a fractional index, so `timeToX` interpolates between whole bars. Before this, any point not on a bar of the current timeframe (a 4H point on 1W, a Saturday on 1W) was drawn at the left edge.
- **Touch:** only the selected drawing drags; other lines are picked by a still tap, so pinch/pan starting on a line moves the chart. Hit-testing picks the nearest line (so a line inside a Fib can be tapped).
- **Shortcuts:** Ctrl+C/V/D/Z, Delete, Esc, Alt+T/R/H/C/F/E/W/D (by `e.code`, so a Thai keyboard layout works)

**Auto Elliott (EW box, on by default)**
- Zigzag pivots at 6 sizes (3–20× the median bar range). Counts are chains of the finest pivots where each leg spans the extremes between its ends, so a count can mix swing sizes (a big wave 2 and a small sub-swing inside 3). A chain ends at the latest pivot of any size. Wave 0 must be a clear turn: no lower low (for an up count) since price was last above wave 1. Stale counts are dropped: the last leg must not be fully undone since, and after a finished 3 price must not have reached wave 1. The legend also names the runner-up (สำรอง). Every chain as an impulse (done, in wave 5, or just after wave 3), a diagonal, a contracting triangle (each leg shorter, C/D/E inside A/B/C), or an ABC where C passes A. An ABC becomes W-X-Y when, at the first smaller size that splits its legs, W has 3 legs and Y has 3 or more (the A of a zigzag splits into 5). Counts that break the hard rules or a truncated 5th are dropped. The rest are scored by log-distance to the usual Fibo ratios.
- Only the best one is shown, and only if its fit is at least 40%: a dashed magenta line plus one legend line with the next step and the invalidation level. Otherwise the legend says nothing fits. It is never saved and never takes a tap.

**Claude's daily count (no API key)**
- A scheduled cloud session on the owner's Claude plan follows `ai/PLAYBOOK.md` every morning (07:19 Bangkok, Opus 5.6; settings and the attached repository: https://claude.ai/code/routines/trig_01HmBSX7rFyzxSYfpt29JoYQ): counts every chart on the page (BTC, ETH, SOL, XRP, DOGE, XAU, DXY), writes `ai/latest.json`, appends a forecast to `ai/journal.jsonl`, keeps `ai/LESSONS.md`, pushes `ai/` only. `ai/ew.mjs` fetches prices, settles forecasts on 1H candles and refuses broken files.
- The page reads `ai/latest.json` (`loadAi`), shows one orange line (tap to open) and dashed orange drawings on their own timeframe, and warns once price passes `invalid`. While they show, the automatic count is hidden. "Claude วิเคราะห์" in ƒx turns it off.
- **The weekly count is the main one** (owner's rule, 29 Dec 2026): it covers the whole weekly history of every chart, 1D and 4H are its inside, and `node ai/ew.mjs check` refuses a chart without `1W` drawings or a changed `1W` without `weeklyChange`. On 1D with more than 700 bars in view the page shows the `1W` drawings instead of the 1D ones (`aiLines`).
- **Rules before publishing:** `check` also refuses any drawn wave that breaks the hard rules (the page's own `elliottIssues`/`diagonalIssues`, plus zigzag, flat and triangle rules) and any `1W` wave without `legs` (`?` = unclear). `node ai/ew.mjs fib` prints the ratios, always in % for the coins and gold, points for DXY. Ratios are shown to the counter, not enforced: Fibonacci is a guideline, not a rule. `node ai/ew.mjs legs` fills `legs` in: it cuts each leg at its two biggest pullbacks on daily bars and reads 5, 3 or `?`. Calibrated on simulated paths: clean fives and threes 96–100% right, but a random walk still reads 5 about 30% of the time, so it filters, it does not prove. A standing weekly wave is replaced only by a rival with at least 2 fewer misfit legs, or once price breaks `invalid`.
- The record compares hits with a random walk on the same target/stop. Under ~30 settled forecasts it proves nothing.
- ⋯ → "ถาม Claude เรื่องกราฟนี้" opens claude.ai with the chart written out (`?q=`); the owner presses send.

**Android app (`android/`, download: https://stevetar.github.io/crypto-chart/crypto-chart.apk)**
- A Trusted Web Activity: the phone's browser (Samsung Internet, Chrome) shows the live page as an app, so page changes need no new APK, and login, saved lines and file import are shared with that browser. A plain WebView would break Google login.
- The address bar disappears only once `https://stevetar.github.io/.well-known/assetlinks.json` exists. That needs a public repository named `stevetar.github.io` holding `android/assetlinks.json` at that path plus an empty `.nojekyll`.
- Build: `CC_KEYSTORE=… CC_PASS=… gradle :app:assembleRelease` in `android/` (Android SDK 36). The signing key is with the owner, never in this repository; without it no update can install over the app. Raise `versionCode` each time.

**Trades and sync**
- **Trades:** import Excel/CSV, or link a Google Sheet. The link is polled every 30s; tabs `Journal`, `Crypto`, `Crypto(old)` are read through the gviz CSV endpoint and headers are guessed in Thai or English.
- **Trade markers:** buy markers are green while still held and red once sold or the target is hit.
- **Google login + cloud sync:** Firebase project `crypto-chart-4607a`, config inside `index.html`. Google sign-in is enabled, `stevetar.github.io` is an authorized domain, and Firestore is in `asia-southeast1` with the rules above. It has been confirmed working on the owner's phone.

## Testing
```bash
npm pack lightweight-charts@5.2.1 xlsx@0.18.5 && tar xzf lightweight-charts-5.2.1.tgz && mkdir x && tar xzf xlsx-0.18.5.tgz -C x
node test.mjs $PWD/package/dist/lightweight-charts.standalone.production.js $PWD/x/package/dist/xlsx.full.min.js   # prints "ok"
node walkthrough.cjs $PWD/index.html $PWD/package/dist/lightweight-charts.standalone.production.js /tmp/shots     # "ALL CHECKS PASSED"; add `desktop` or `phone` to run the halves side by side (~35s)
```
- Playwright and Chromium come preinstalled in the cloud container. If an ESM `import` of playwright fails, use `createRequire`, as `test.mjs` does.
- Tests set `window.FIREBASE_CONFIG = null` to run local-only. The sync test fakes Firebase across two browser contexts.
- The cloud container's proxy blocks `github.io`, so the live page can't be opened from there; test against mocks. The environment allows `www.okx.com`, `data-api.binance.vision`, `api.frankfurter.dev` and `min-api.cryptocompare.com` for real price data.
- After UI changes, look at walkthrough screenshots. Two traps were caught this way: `[hidden]` losing to `display:flex` (fixed by the global `[hidden]{display:none!important}`), and the toolbar eating taps.

## Conventions
- **Code style:** smallest working change; `ponytail:` comments mark deliberate shortcuts and their upgrade path. The owner turned on the ponytail skill (`/ponytail full`).
- **Commits:** end with the Co-Authored-By and Claude-Session lines the harness asks for.
- **Data honesty:** price analysis is a wave count, not a prediction. Say what is assumed, and never invent numbers.

## Open ideas the owner may ask for next
- Price alerts (the ⏰ in TradingView's toolbar). They need a server or push service to work while the page is closed, so this was not built.
- Toggles for individual Fib levels, a 66% level in retracement and 123.6% in extension (offered, not yet requested).
- Per-line EMA toggles and colours (offered).

## Last analysis given (weekly BTCUSDT, for continuity)
- **Count:** 0 = 3,156 (2018-12-10) → ① 69,000 (2021-11-08) → ② 15,476 (2022-11-21) → ③ 126,200 (2025-10-06) → ④? 40,833 (2026-11-30)
- **Shape:** a diagonal, since 4 overlaps 1. It looks expanding on a linear scale and contracting on log.
- **Wave 4:** an A-B-C (80,600 / 97,924 / 40,833) with C = 1.25×A. The low retraced 77.1% of wave 3, so 39–41k is a confluence zone.
- **Wave 5 targets** (Fib extension 15,476 / 126,200 / 40,833): 151.6k / 177.7k / 220k.
- **Bear alternative:** −77% to −84% from the top gives 29k–20k.
- **Update 2026-12-08 (OKX index):** wave 4 low is 40,802.6 (2026-12-05). C counts as a contracting ending diagonal: 97,936 / 60,183 / 87,390 / 55,114 / 64,515 / 40,802. The bounce to 48,737 may be a 5-wave impulse in its 4th wave. The 49.1–49.9k zone decides it; 64,515 confirms.
- **Weekly-close pivots:** above 52–53k leans up; below 40,833 leans down; below 15,476 the count is invalid.
