// Runs the SOC-1 scenario (docs/soc/soc-1.md) in a real browser on a fresh store.
// usage: ASLA_TEST_CHROME=<chrome> node docs/soc/evidence/run_soc1_workflow.mjs <alerts.json> <empty work dir>
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {launchTestChrome} from '../../../tests/a11y_browser.mjs';

const [alerts, work] = process.argv.slice(2), port = 8019, base = `http://127.0.0.1:${port}`;
const db = join(work, 'workflow.db'), py = ['run', '--locked', 'python', '-m'];
assert(!existsSync(db), 'the work directory must not hold an earlier run');
mkdirSync(work, {recursive: true});
console.log(execFileSync('uv', [...py, 'app.soc.load', alerts, '--db', db], {encoding: 'utf8'}));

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
const browser = await launchTestChrome();
try {
  await start();
  const context = await browser.newContext({viewport: {width: 1480, height: 1000}});
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(String(e)));
  const shot = (name, fullPage = false) => page.screenshot({path: join(work, `${name}.png`), fullPage});
  const axe = async (name) => {
    const found = (await new AxeBuilder({page}).analyze()).violations;
    assert.deepEqual(found.map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]), [], name);
  };

  // 1. One incident holds thousands of alerts.
  await page.goto(`${base}/soc/`);
  await page.getByText('332개 중 1–50').waitFor();
  await shot('1-queue'); await axe('queue');
  await page.locator('#pick-server').selectOption('10.143.2.4');
  await page.locator('#pick-sort').selectOption('alerts');
  await page.locator('tbody tr').first().getByText('7,637').waitFor();
  const lead = (await page.locator('tbody a').first().textContent()).slice(1);
  ok(`대기열에서 경보 7,637건을 사건 #${lead} 하나로 열었다`);
  await page.locator('tbody a').first().click();

  // 2. The source is a shared VPN address.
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
      await page.locator('.pane h3', {hasText: pin}).waitFor();
      await page.locator('#pin').click();
    }
    if (id === 'Q3') await shot('3-answer');
    await page.locator('#save').click();
    await page.locator(`#edit-${id}`, {hasText: '답 바꾸기'}).waitFor();
  }
  await answer('Q1', {result: 'suspicious', observation: 'alerts_only', note: 'VPN 서버 주소에서 자동 탐색 도구의 요청이 나왔다. 실제 사용자는 이 주소만으로 알 수 없다.', asset: /vpn, VPN 서버/});
  await answer('Q2', {result: 'not_found', observation: 'alerts_only', note: '웹 요청이 성공했다는 경보는 찾지 못했다. 원본 접속 로그는 확인하지 않았다.'});
  await answer('Q3', {result: 'suspicious', observation: 'alerts_only', note: '약 39분 뒤 같은 서버에서 root 권한 실행이 기록되었다. 웹 요청과의 인과관계는 확인하지 않았다.', pin: 'Successful sudo to ROOT'});
  await page.locator('#decide').click();
  await page.locator('#kind-benign').check();
  const blocked = await page.locator('.blocked').textContent();
  assert.match(blocked, /Q2: 찾지 못함 \(경보만 확인\)/); assert.match(blocked, /Q4: 확인하지 않음/);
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
  assert.deepEqual([Object.keys(after.answers).length, after.links.length, after.decisions.length], [3, 1, 1]);
  await page.reload();
  await page.locator('.verdict', {hasText: 'VPN 접속 기록'}).waitFor();
  await shot('5-handed-off', true); await axe('handed off');
  ok('서버를 재시작해도 답 3개, 연결 1개, 판단 1개가 그대로다');

  // 7. Report, as page and as file.
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', {name: '파일로 저장'}).click()]);
  await download.saveAs(join(work, 'report.html'));
  const report = readFileSync(join(work, 'report.html'), 'utf8');
  for (const text of ['판단: 이관', '확인하지 못한 사항', 'sudo to ROOT', 'da4b882de7df765d', 'VPN 접속 기록에서']) assert(report.includes(text), text);
  await page.goto(`${base}/soc/incidents/${lead}/report`);
  await shot('6-report', true); await axe('report');
  await page.pdf({path: join(work, 'report.pdf')});
  ok('인수인계 보고서를 화면, HTML 파일, PDF로 만들었다');

  // Small screen must not scroll sideways.
  await page.setViewportSize({width: 390, height: 844});
  await page.goto(`${base}/soc/#/incident/${lead}`);
  await page.locator('.verdict').waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await shot('7-narrow');
  assert.deepEqual(problems, []);
  ok('브라우저 콘솔 오류와 자동 접근성 위반이 없다');
} finally {
  await browser.close();
  if (server?.exitCode === null) await stop().catch(() => {});
}
