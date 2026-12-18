// Measures the baseline screen (commit 72b3626) and this one with the same method and the same data.
// These are properties of the screen. They are not measurements of a person's workload, fatigue or accuracy.
// usage: node docs/soc/evidence/compare_ui.mjs <baseline url> <candidate url> [webkit|chromium]
import assert from 'node:assert/strict';
import {chromium, webkit} from 'playwright';

const [before, after, engine = 'webkit'] = process.argv.slice(2), browser = await {webkit, chromium}[engine].launch();
// Where each version shows the same thing.
const OLD = {ready: '.analysis pre', list: '.first button', reasons: '.analysis .reasons', detections: '.picks button', source: '.analysis .fields', start: '.analysis .act', open: '.analysis .scroll > p.soft'};
const NEW = {ready: '.proof .fields', list: '.first button', reasons: '.analysis .reasons', detections: '.picks button[aria-pressed]', source: '.proof .fields', start: '.next .act', open: '.open-items'};

const look = (s) => {
  const shown = (e) => {
    const r = e.getBoundingClientRect(); if (!r.width || r.bottom > innerHeight + 1 || r.top < -1) return false;
    for (let q = e.parentElement; q && q !== document.body; q = q.parentElement) if (/auto|scroll|hidden/.test(getComputedStyle(q).overflowY)) { const b = q.getBoundingClientRect(); if (r.bottom > b.bottom + 2 || r.top < b.top - 2) return false; }
    return true;
  };
  const all = (q) => [...document.querySelectorAll(q)], at = (q) => { const r = document.querySelector(q).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  const far = (a, b) => Math.round(Math.hypot(a[0] - b[0], a[1] - b[1])), walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), texts = [];
  while (walk.nextNode()) { const e = walk.currentNode.parentElement; if (walk.currentNode.data.trim() && !e.closest('.sr, option, title, svg.hologram') && shown(e)) texts.push(parseFloat(getComputedStyle(e).fontSize)); }
  const rows = all(`${s.source} dt`).filter(shown).map((e) => e.textContent);
  return {
    panels: all('.glass').filter((e) => e.getClientRects().length).length, texts: texts.length, 'texts under 13px': texts.filter((x) => x < 13).length,
    'small targets (<24px)': all('button, a, select, input, summary').filter((e) => shown(e) && !e.closest('.sr') && (e.getBoundingClientRect().height < 23.5 || e.getBoundingClientRect().width < 23.5)).length,
    'detections in view': `${all(s.detections).filter(shown).length} of ${all(s.detections).length}`, 'evidence fields in view': rows.length, 'raw line location in view': rows.includes('원본 로그'),
    'tab stops before the first incident': (() => { const f = all('a[href], button:not(:disabled), select, input, summary, [tabindex="0"]').filter((e) => e.checkVisibility()); return f.indexOf(document.querySelector(s.list)); })(),
    'open work in view': all(s.open).some(shown), 'start in view': all(s.start).some(shown),
    'list to reasons px': far(at(s.list), at(s.reasons)), 'list to start px': far(at(s.list), at(s.start)),
  };
};
async function open(url, s, size) {
  const page = await browser.newPage({viewport: size}); await page.goto(`${url}#/`); await page.locator(s.ready).waitFor(); await page.waitForTimeout(900);
  return page;
}
// Share of pixels on an edge. Edge density is one of the clutter measures in Rosenholtz et al. (2007); threshold fixed here.
async function edges(page) {
  const shot = (await page.screenshot()).toString('base64'), blank = await browser.newPage();
  const share = await blank.evaluate(async (data) => {
    const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
    const c = Object.assign(document.createElement('canvas'), {width: image.width, height: image.height}), g = c.getContext('2d'); g.drawImage(image, 0, 0);
    const {data: d} = g.getImageData(0, 0, c.width, c.height), w = c.width, l = (i) => .299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2]; let n = 0;
    for (let y = 1; y < c.height - 1; y++) for (let x = 1; x < w - 1; x++) { const i = (y * w + x) * 4; if (Math.hypot(l(i + 4) - l(i - 4), l(i + w * 4) - l(i - w * 4)) > 40) n++; }
    return n / (w * c.height);
  }, shot);
  await blank.close(); return `${(share * 100).toFixed(1)}%`;
}
// The same jobs, with the actions each version needs. Every step must really work.
const jobs = {
  'attach an alert to a question': [
    [['.analysis .act'], ['.activity'], ['#edit-Q1'], ['#pin']], [['.next .act'], ['.activity'], ['#pin'], ['#edit-Q1']]],
  'look at an asset and return to the incident': [[['.assets button'], ['.first button']], [['.thing[data-id="asset:vpn"]'], ['.actions button']]],
  'read the raw text of the chosen alert': [[], [['.raw summary']]],
  'see which logs exist for every server': [[], [['#sheet']]],
  'compare alert counts of all assets': [[], [['#sheet']]],
};

const table = [];
for (const size of [{width: 1440, height: 900}, {width: 1280, height: 720}]) {
  const [a, b] = [await open(before, OLD, size), await open(after, NEW, size)], x = {...await a.evaluate(look, OLD), 'edge density': await edges(a)}, y = {...await b.evaluate(look, NEW), 'edge density': await edges(b)};
  for (const key of Object.keys(y)) table.push([`${size.width}x${size.height}`, key, x[key], y[key]]);
  await a.close(); await b.close();
}
const size = {width: 1440, height: 900};
for (const [job, versions] of Object.entries(jobs)) {
  const counts = [];
  for (const [k, steps] of versions.entries()) {
    const page = await open([before, after][k], [OLD, NEW][k], size);
    for (const [target] of steps) { await page.locator(target).first().click(); await page.waitForTimeout(900); }
    if (job.startsWith('attach')) assert.equal(await page.locator('.reply .pin').count(), 1);
    if (job.startsWith('look')) assert.match(await page.locator('.analysis h2').textContent(), /사건 #265/);
    counts.push(steps.length); await page.close();
  }
  table.push(['clicks', job, ...counts]);
}
// The known fault of the baseline: the preview followed the pointer.
for (const [k, url] of [before, after].entries()) {
  const page = await browser.newPage({viewport: size}); await page.goto(`${url}#/queue`); await page.locator('.preview .act').waitFor();
  const row = await page.locator('.incident').first().boundingBox(), button = await page.locator('.preview .act').boundingBox(), low = await page.locator('.incident').nth(7).boundingBox();
  await page.mouse.move(row.x + 600, row.y + 30); await page.mouse.move(low.x + 700, low.y + 20, {steps: 15}); await page.mouse.move(button.x + 40, button.y + 5, {steps: 10});
  const opened = await page.locator('.preview .act').getAttribute('href');
  if (k) table.at(-1)[3] = opened; else table.push(['fault', 'aimed at #265 over other rows, button opens', opened, '']);
  await page.close();
}
console.log(`| | Measure | 72b3626 | This version |\n|---|---|---|---|\n${table.map((r) => `| ${r.join(' | ')} |`).join('\n')}`);
await browser.close();
