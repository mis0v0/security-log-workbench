// Runs the SOC-1 scenario (docs/soc/soc-1.md) and the SOC-2 screens (docs/soc/soc-2.md) on a fresh store.
// usage: ASLA_TEST_CHROME=<chrome> node docs/soc/evidence/run_workflow.mjs <alerts.json> <raw log dir> <empty work dir> [webkit]
// "webkit" uses Playwright's WebKit build. That is the same engine family as Safari, not Safari itself.
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {webkit} from 'playwright';
import {launchTestChrome} from '../../../tests/a11y_browser.mjs';

const [alerts, rawLogs, work, engine] = process.argv.slice(2), port = 8019, base = `http://127.0.0.1:${port}`;
const db = join(work, 'workflow.db'), py = ['run', '--locked', 'python', '-m'];
assert(!existsSync(db), 'the work directory must not hold an earlier run');
mkdirSync(work, {recursive: true});
console.log(execFileSync('uv', [...py, 'app.soc.load', alerts, '--db', db], {encoding: 'utf8'}));
console.log(execFileSync('uv', [...py, 'app.soc.rawlog', rawLogs, '--db', join(work, 'raw.db')], {encoding: 'utf8'}));

let server;
async function start() {
  server = spawn('uv', [...py, 'app.soc.web', '--db', db, '--port', String(port)], {stdio: 'inherit', detached: true});
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${base}/soc/`)).ok) return; } catch { /* not ready */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}
async function stop() {
  const gone = new Promise((r) => server.once('exit', r));
  process.kill(-server.pid, 'SIGTERM');
  await gone;
}
const ok = (text) => console.log(`확인: ${text}`);
const browser = engine === 'webkit' ? await webkit.launch() : await launchTestChrome();
try {
  await start();
  const context = await browser.newContext({viewport: {width: 1680, height: 1000}});
  const page = await context.newPage();
  const problems = [];
  // WebKit reports its own inline style inside every <select> it creates as a style-src-attr violation.
  const ours = (m) => !(engine === 'webkit' && m.text().startsWith('Refused to apply a stylesheet'));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && ours(m) && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(String(e)));
  const shot = (name, fullPage = false) => page.screenshot({path: join(work, `${name}.png`), fullPage});
  const axe = async (name) => {
    const found = (await new AxeBuilder({page}).analyze()).violations;
    assert.deepEqual(found.map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]), [], name);
  };

  const settled = async () => { await page.locator('.columns:not([aria-busy]) .analysis pre').waitFor(); await page.waitForTimeout(700); };
  const get = async (path) => (await fetch(`${base}/api/soc/${path}`)).json();

  // Overview: every number on the screen equals the store, and the graph leads to evidence.
  await page.goto(`${base}/soc/`);
  await page.locator('.thing').first().waitFor(); await page.locator('.first li').first().waitFor(); await page.locator('.analysis pre').waitFor();
  await shot('0-overview'); await axe('overview');
  const all = await get('graph'), overview = await get('overview');
  assert.equal(all.alerts, overview.analyzed);
  assert.equal(all.nodes.reduce((n, x) => n + x.alerts, 0), overview.analyzed);
  const {series} = await get('situation');
  assert.equal([...series.low, ...series.high].reduce((a, b) => a + b), overview.analyzed);
  assert.equal(await page.locator('.states b').first().textContent(), String(overview.states.new));
  assert.deepEqual(await page.locator('.strip dd').allTextContents(), [overview.states.new, overview.raw, overview.copies].map((n) => n.toLocaleString('ko-KR')));
  ok(`현황의 경보 합계 ${overview.analyzed}건이 서버별 합계, 시간대별 합계와 같다`);
  await page.locator('.thing[data-id="ip:192.168.230.122"]').click();
  await page.locator('.analysis', {hasText: '자산 목록에 없는 내부 대역'}).waitFor(); await settled(); await shot('0-node');
  await page.locator('.relations button', {hasText: 'webserver'}).first().click();
  await page.locator('.analysis', {hasText: '24건에서 192.168.230.122'}).waitFor(); await shot('0-edge');
  ok('자산을 누르면 관련 탐지와 관계가, 관계를 누르면 근거가 나온다');
  // An incident, its recorded alert and the raw line change together.
  await page.locator('.first button', {hasText: '#269'}).click();
  await page.locator('.analysis h2', {hasText: '사건 #269 webserver'}).waitFor();
  const pick = page.locator('.picks button').nth(1); await pick.click(); assert.equal(await pick.getAttribute('aria-pressed'), 'true');
  const line = await page.locator('.analysis pre').textContent(); assert(line.length > 20);
  await page.locator('.assets button', {hasText: 'webserver'}).click(); await page.locator('.analysis h2', {hasText: /^webserver$/}).waitFor();
  assert.match(page.url(), /pick=node/); await page.reload(); await page.locator('.analysis h2', {hasText: /^webserver$/}).waitFor();
  ok('사건, 자산, 탐지를 고르면 상세 분석과 원문이 함께 바뀌고 새로 고쳐도 남는다');
  // The common filter: totals, graph, list and queue link all follow it.
  await page.locator('#common-server').selectOption('10.143.2.4');
  const one = await get('situation?server=10.143.2.4'), same = await get('incidents?server=10.143.2.4');
  assert.equal(one.incidents, same.total); assert.equal((await get('graph?server=10.143.2.4')).alerts, one.alerts.analyzed);
  await page.locator('.strip dd', {hasText: new RegExp(`^${one.incidents}$`)}).first().waitFor();
  await page.locator('.foot-row a', {hasText: `${one.incidents}개`}).waitFor(); await settled(); await shot('0-server');
  await page.getByRole('button', {name: '초기화'}).click(); await page.locator('.strip dd', {hasText: /^332$/}).waitFor();
  ok(`서버를 고르면 사건 ${one.incidents}개로 수치, 그래프, 목록이 같이 바뀌고 초기화된다`);
  // Enlarge, then change the share between graph and details.
  await page.getByRole('button', {name: '크게 보기'}).click(); await page.waitForTimeout(300); await shot('0-large'); await page.keyboard.press('Escape');
  const tall = async () => (await page.locator('.stage').boundingBox()).height, height = await tall();
  await page.locator('.splitter').press('ArrowUp'); await page.locator('.splitter').press('ArrowUp'); assert(await tall() < height);
  await page.locator('.splitter').dblclick(); await page.waitForTimeout(300); assert.equal(await tall(), height);
  ok('그래프를 크게 보고 되돌리며, 그래프와 상세 분석의 높이를 바꿀 수 있다');
  if (await page.locator('.thing.chosen').count()) await page.keyboard.press('Escape');
  await page.getByRole('button', {name: '01-22', exact: true}).click();
  const second = await get(`graph?begin=${Date.UTC(2022, 0, 22) / 1000}&end=${Date.UTC(2022, 0, 23) / 1000 - 0.001}`);
  await page.locator('.left .big', {hasText: second.alerts.toLocaleString('ko-KR')}).waitFor();
  const box = await page.locator('.timeline svg').boundingBox();
  await page.mouse.move(box.x + box.width * .76, box.y + 30); await page.mouse.down();
  await page.mouse.move(box.x + box.width * .80, box.y + 30, {steps: 6}); await page.mouse.up();
  await page.locator('.custom', {hasText: '01-24'}).waitFor(); await settled(); await shot('0-range');
  ok('기간을 단추와 끌기로 바꾸면 그래프와 사건 목록이 함께 바뀐다');
  await page.getByRole('button', {name: '초기화'}).click(); await page.locator('.strip dd', {hasText: /^332$/}).waitFor(); await page.waitForTimeout(500);
  const thing = page.locator('.thing[data-id="asset:vpn"]'), place = () => thing.getAttribute('transform'), was = await place();
  const spot = await thing.locator('.ring.outer').boundingBox();
  await page.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2); await page.mouse.down(); await page.mouse.move(spot.x + 90, spot.y + 50, {steps: 5}); await page.mouse.up();
  assert.notEqual(await place(), was);
  await page.getByRole('button', {name: '화면 맞춤'}).click(); assert.equal(await place(), was);
  const view = () => page.locator('.hologram > g').getAttribute('transform'), zoom = await view();
  await page.mouse.move(700, 450); await page.mouse.wheel(0, -300); await page.waitForTimeout(300); assert.notEqual(await view(), zoom);
  ok('자산 끌기, 확대, 화면 맞춤이 동작한다');

  // The title bar moves between screens for real, and the filters belong to the overview only.
  await page.goto('about:blank'); await page.goto(`${base}/soc/#/`); await page.locator('.analysis pre').waitFor();
  await page.locator('#menu').getByText('원본 로그').click(); await page.locator('#log-run').waitFor(); assert.equal(await page.locator('#tools > *').count(), 0);
  await page.locator('#back').click(); await page.locator('#common-server').waitFor(); await page.locator('.analysis pre').waitFor();
  await page.locator('#forward').click(); await page.locator('#log-run').waitFor();
  ok('상단바의 이전, 다음 단추와 메뉴가 실제 화면 이동으로 동작한다');

  // 1. One incident holds thousands of alerts.
  await page.goto(`${base}/soc/#/queue`);
  await page.getByText('332개 중 1–50').waitFor();
  await shot('1-queue'); await axe('queue');
  await page.locator('#pick-q').fill('192.168.230.122'); await page.locator('#pick-q').press('Enter');
  const named = (await get('incidents?q=192.168.230.122')).total;
  await page.getByText(`${named}개 중 1–${named}`).waitFor();
  await page.getByRole('link', {name: '조건 지우기'}).click(); await page.getByText('332개 중').waitFor();
  ok(`대기열에서 IP로 찾으면 사건 ${named}개만 남는다`);
  await page.locator('#pick-server').selectOption('10.143.2.4');
  await page.waitForURL(/server=/); await page.locator('#pick-sort').selectOption('alerts'); await page.waitForURL(/sort=/);
  await page.locator('.incident').first().getByText('7,637').waitFor();
  const lead = (await page.locator('.incident .number').first().textContent()).slice(1);
  ok(`대기열에서 경보 7,637건을 사건 #${lead} 하나로 열었다`);
  await page.locator('.incident .open').first().click();

  // 2. The source is a shared VPN address.
  await page.locator('.centre .thing[data-id="asset:vpn"]').click();
  await page.getByText('여러 사용자가 공유하는 주소').first().waitFor();
  ok('출발지가 공유 VPN 주소로 표시된다');

  // 3. Review the later account switch and link it.
  const candidate = page.locator('li.candidate', {hasText: '39분 28초 뒤'});
  assert.match(await candidate.textContent(), /sudo to ROOT/);
  await shot('2-incident'); await axe('incident');
  await candidate.getByRole('button', {name: '함께 조사'}).click();
  const linked = page.locator('li.member', {hasText: '함께 조사 #'});
  await linked.waitFor();
  await page.getByText('39분 28초 동안').waitFor();
  const counts = (await linked.locator('.activity .nowrap').allTextContents()).map((t) => parseInt(t, 10));
  assert.equal(counts.reduce((a, b) => a + b), 6);
  ok('계정 전환 사건을 연결했고 권한 상승 경보 6건이 모두 나타난다');

  // 4-5. Answer with evidence, then try to close as benign.
  async function answer(id, {result, observation, note = '', pin, asset}) {
    await page.locator(`#edit-${id}`).click();
    await page.locator(`#result-${id}`).selectOption(result);
    await page.locator(`#obs-${id}`).selectOption(observation);
    await page.locator('#note').fill(note);
    if (asset) await page.getByLabel(asset).check();
    if (pin) {
      await page.locator('.activity', {hasText: pin}).first().click();
      await page.locator('.centre h3', {hasText: pin}).waitFor();
      await page.locator('#pin').click();
    }
    if (id === 'Q3') await shot('3-answer');
    await page.locator('#save').click();
    await page.locator(`#edit-${id}`, {hasText: '답 바꾸기'}).waitFor();
  }
  await answer('Q1', {result: 'suspicious', observation: 'alerts_only', note: 'VPN 서버 주소에서 자동 탐색 도구의 요청이 나왔다. 실제 사용자는 이 주소만으로 알 수 없다.', asset: /vpn, VPN 서버/});
  await answer('Q2', {result: 'not_found', observation: 'alerts_only', note: '웹 요청이 성공했다는 경보는 찾지 못했다. 원본 접속 로그는 확인하지 않았다.'});
  await answer('Q3', {result: 'suspicious', observation: 'alerts_only', note: '약 39분 뒤 같은 서버에서 root 권한 실행이 기록되었다. 웹 요청과의 인과관계는 확인하지 않았다.', pin: 'Successful sudo to ROOT'});

  // Raw log: the alerted line, the lines around it, and a lookup as verified evidence.
  await page.locator('.activity', {hasText: 'Successful sudo to ROOT'}).first().click();
  await page.locator('.centre h3', {hasText: 'Successful sudo to ROOT'}).waitFor();
  await page.locator('#to-raw').click();
  await page.locator('.outcome.found').waitFor();
  assert(await page.locator('.lines li', {hasText: 'sudo:'}).count() > 0); await shot('3-raw'); await axe('raw log');
  await page.locator('#edit-Q4').click(); await page.locator('#result-Q4').selectOption('unchecked');
  await page.locator('.lines li', {hasText: 'Successful su for jhall by www-data'}).getByRole('button', {name: '근거로 추가'}).click();
  await page.locator('#save').click(); await page.locator('#edit-Q4', {hasText: '답 바꾸기'}).waitFor();
  // Requests under the upload folder are in the web log, and none of them raised an alert.
  await page.locator('#log-name').selectOption('apache2/intranet.smith.russellmitchell.com-access.log');
  await page.locator('#log-begin').fill('2022-01-24 03:00:00'); await page.locator('#log-end').fill('2022-01-24 05:38:06');
  await page.locator('#log-text').fill('wp-content/uploads/'); await page.locator('#log-run').click();
  await page.locator('.compare').waitFor(); await page.waitForTimeout(400); await shot('3-web-raw');
  await page.locator('#edit-Q2').click(); await page.locator('.lines li:not(.alerted)').last().getByRole('button', {name: '근거로 추가'}).click();
  await page.locator('#save').click(); await page.locator('.small', {hasText: 'access.log'}).first().waitFor();
  ok(`업로드 폴더 요청을 원본 웹 로그에서 찾아 근거로 붙였다: ${(await page.locator('.compare').textContent()).trim()}`);
  await page.locator('#log-name').selectOption('suricata/eve.json'); await page.locator('#log-run').click();
  await page.locator('.outcome.not_held').waitFor();
  const kept = (await get(`incidents/${lead}`)).lookups.map((x) => x.status);
  assert.deepEqual(kept, ['found', 'found', 'not_held']);
  ok('원본 로그에서 경보 없는 줄까지 확인했고, 원문이 없는 로그는 "없음"과 구분된다');
  await page.locator('#tab-graph').click();

  await page.locator('#decide').click();
  await page.locator('#kind-benign').check();
  const blocked = await page.locator('.blocked').textContent();
  assert.match(blocked, /Q2: 찾지 못함 \(경보만 확인\)/); assert.match(blocked, /Q4: 확인하지 않음/); assert.match(blocked, /연결 후보를 검토하지 않음|Q6: /);
  assert(await page.locator('#confirm').isDisabled());
  await shot('4-blocked'); await axe('decision');
  ok('정상 확인이 막히고 부족한 질문이 표시된다');

  // 6. Hand off.
  await page.locator('#kind-handoff').check();
  await page.locator('#reason').fill('공유 VPN 주소에서 나온 웹 탐색과 이후 root 권한 실행을 함께 확인해야 한다. 현재 경보만으로 성공 여부와 실제 사용자를 알 수 없다.');
  await page.locator('#next').fill('1. VPN 접속 기록에서 해당 시각의 사용자를 확인한다.\n2. intranet-server의 원본 웹 접속 로그를 03:56부터 04:40까지 확인한다.');
  await page.locator('#confirm').click();
  await page.locator('.state.handed_off').waitFor();

  // Restart: stop the server process, start a new one and read everything back.
  const before = await (await fetch(`${base}/api/soc/incidents/${lead}`)).json();
  await stop(); await start();
  const after = await (await fetch(`${base}/api/soc/incidents/${lead}`)).json();
  assert.deepEqual(after, before);
  assert.deepEqual([Object.keys(after.answers).length, after.links.length, after.decisions.length], [4, 1, 1]);
  await page.reload();
  await page.locator('.verdict', {hasText: 'VPN 접속 기록'}).waitFor();
  await shot('5-handed-off', true); await axe('handed off');
  ok('서버를 재시작해도 답 4개, 연결 1개, 판단 1개가 그대로다');

  // 7. Report, as page and as file.
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', {name: '파일로 저장'}).click()]);
  await download.saveAs(join(work, 'report.html'));
  const report = readFileSync(join(work, 'report.html'), 'utf8');
  for (const text of ['판단: 이관', '확인하지 못한 사항', 'sudo to ROOT', 'da4b882de7df765d', 'VPN 접속 기록에서', 'Successful su for jhall by www-data', '원문 없음']) assert(report.includes(text), text);
  await page.goto(`${base}/soc/incidents/${lead}/report`);
  await shot('6-report', true); await axe('report');
  if (engine !== 'webkit') await page.pdf({path: join(work, 'report.pdf')});
  ok('인수인계 보고서를 화면, HTML 파일, PDF로 만들었다');

  // Small screen must not scroll sideways.
  await page.setViewportSize({width: 390, height: 844});
  await page.goto(`${base}/soc/#/incident/${lead}`);
  await page.locator('.verdict').waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await shot('7-narrow');
  for (const hash of ['#/', '#/queue', '#/logs']) for (const width of [390, 820, 1280]) {
    await page.setViewportSize({width, height: 844}); await page.goto(`${base}/soc/${hash}`); await page.waitForLoadState('networkidle'); await page.waitForTimeout(300);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${hash} ${width}`);
    if (width === 390) await axe(`${hash} ${width}`);
  }
  // The overview fits the window on desktop: no page scroll, nothing outside its panel.
  for (const [width, height] of [[1440, 900], [1536, 864], [1280, 720], [1280, 660], [1920, 1080], [1180, 760]]) {
    await page.setViewportSize({width, height}); await page.goto('about:blank'); await page.goto(`${base}/soc/#/`);
    await page.locator('.analysis pre').waitFor(); await page.waitForTimeout(500);
    const out = await page.evaluate(() => [...document.querySelectorAll('.bar *, .dash *')].filter((e) => {
      if (e.closest('svg, .sr, .sheet, .scroll *') || !e.getClientRects().length || !e.closest('.glass')) return false;
      const r = e.getBoundingClientRect(), g = e.closest('.glass').getBoundingClientRect();
      return r.right > g.right + 1 || r.bottom > g.bottom + 1 || r.left < g.left - 1 || r.top < g.top - 1 || r.right > innerWidth || r.bottom > innerHeight;
    }).map((e) => `${e.tagName}.${e.className} ${e.textContent.slice(0, 20)}`));
    assert.deepEqual(out, [], `${width}x${height}`);
    const page_ = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
    assert.deepEqual(page_, [width, height]);
    const inner = await page.evaluate(() => [...document.querySelectorAll('.dash .scroll')].map((e) => { e.scrollTop = 9999; return [e.scrollWidth <= e.clientWidth + 1, Math.abs(e.scrollTop + e.clientHeight - e.scrollHeight) < 2]; }));
    assert(inner.every(([wide, end]) => wide && end), `inner scroll ${width}x${height} ${inner}`);
  }
  ok('데스크톱 크기 6개에서 현황이 스크롤 없이 들어오고, 잘린 요소가 없으며, 판 안쪽 스크롤이 끝까지 간다');
  assert.deepEqual(problems, []);
  ok('브라우저 콘솔 오류와 자동 접근성 위반이 없다');
} finally {
  await browser.close();
  if (server?.exitCode === null) await stop().catch(() => {});
}
