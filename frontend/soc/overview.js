// The overview fits one desktop screen: situation on the left, relations and the
// selected item in the centre, what to look at first on the right.
import { $, h, fill, num, span, full, api, explain, notice, announce, show, shared, query, label, STATES, levelMark, stateMark, reasonList, serverName } from "./ui.js";
import { Hologram, relationList, KINDS } from "./graph.js";
import { timeline, dayButtons } from "./charts.js";
import { SHORT } from "./queue.js";

const CELLS = { held: "원문 있음", part: "원문 일부", not_held: "원문 없음", not_collected: "자료에 없음", unknown: "알 수 없음" };
const RAW = { held: "같은 내용의 원문 줄을 찾지 못함", not_held: "이 컴퓨터에 원문 없음", not_collected: "자료에 수집되지 않음", unknown: "수집 여부를 알 수 없음" };
const wide = () => matchMedia("(min-width: 1180px)").matches;
const head = (title, ...more) => h("div", { cls: "head" }, h("h2", {}, title), ...more);

export async function showOverview(params, current) {
  const filter = { server: params.get("server") || "", begin: Number(params.get("begin")) || null, end: Number(params.get("end")) || null };
  const scope = () => ({ ...filter });
  const load = () => Promise.all([api(`situation?${query(scope())}`), api(`graph?${query(scope())}`), api(`incidents?${query({ ...scope(), reason })}`)]);
  let reason = params.get("reason") || "", pick = params.get("pick") || "", turn = 0, picked = 0;
  let [situation, data, list] = await load();
  if (!current()) return;
  document.title = "관제 현황 - Security Log Workbench";
  const { overview } = shared, options = { accounts: false, silent: false, kinds: new Set(["packet", "record", "account", "switch"]) };

  // Filters and the selection stay in the address, so "back" returns to the same view.
  const remember = () => { const q = query({ ...filter, reason, pick }); history.replaceState(null, "", `#/${q ? `?${q}` : ""}`); shared.last = location.hash; };

  // ---- 중앙: 관계 그래프 ----
  const holo = new Hologram({ label: "경보에 기록된 자산 관계", insets: () => ({ top: stage.clientWidth < 560 ? 84 : 44, bottom: 26 }), onSelect: (s) => (s ? choose(s) : close()) });
  function redraw() {
    const hidden = (n) => (n.kind === "account" && !options.accounts) || (!n.incidents && !options.silent);
    const nodes = data.nodes.filter((n) => !hidden(n)), ids = new Set(nodes.map((n) => n.id));
    holo.setData(nodes, data.edges.filter((e) => ids.has(e.a) && ids.has(e.b) && options.kinds.has(e.kind)));
    nothing.hidden = nodes.length > 0;
  }
  const nothing = h("p", { cls: "nothing", hidden: true }, "이 조건에 기록된 자산이 없습니다.");
  const toggle = (text, checked, change, swatch) => h("label", { cls: "switch" }, h("input", { type: "checkbox", checked, onchange: (e) => { change(e.target.checked); redraw(); mark(); } }), swatch && h("i", { cls: `swatch ${swatch}` }), text);
  const kind = (k) => toggle(KINDS[k], true, (on) => { on ? options.kinds.add(k) : options.kinds.delete(k); }, k);
  const menu = h("details", { cls: "menu", onkeydown: (e) => { if (e.key === "Escape" && menu.open) { e.stopPropagation(); menu.open = false; menu.firstChild.focus(); } } }, h("summary", {}, "표시"),
    h("div", { cls: "sheet" }, kind("packet"), kind("record"), toggle("계정과 계정 전환", false, (v) => { options.accounts = v; }, "account"), toggle("기록 없는 자산", false, (v) => { options.silent = v; })));
  const large = h("button", { type: "button", "aria-pressed": "false", onclick: () => enlarge(!stage.classList.contains("large")) }, "크게 보기");
  holo.controls.append(large);
  const stage = h("section", { cls: "glass panel stage", "aria-label": "자산 관계" }, holo.root, head("자산 관계", menu, holo.controls), nothing,
    h("p", { cls: "caption" }, "경보로 만든 조사 그래프입니다. 실제 배선이나 공격 경로가 아닙니다."));
  function enlarge(on) { stage.classList.toggle("large", on); large.setAttribute("aria-pressed", String(on)); large.textContent = on ? "원래 크기" : "크게 보기"; large.focus(); }

  // ---- 중앙 아래: 고른 대상 ----
  const title = h("div", { cls: "head" }), facts = h("div", { cls: "scroll", tabindex: 0, role: "region", "aria-label": "관찰 내용과 근거" }), proof = h("div", { cls: "scroll", tabindex: 0, role: "region", "aria-label": "관련 경보와 원본 로그" });
  const detail = h("section", { cls: "glass panel analysis", "aria-label": "고른 대상의 상세 분석" }, title, h("div", { cls: "pair" }, facts, proof));
  const heading = (text, small, ...actions) => fill(title, h("h2", {}, text), small && h("span", { cls: "small soft" }, small), h("div", { cls: "row actions" }, actions));
  function close() {
    pick = ""; picked++; remember(); mark();
    heading("상세 분석"); fill(facts, h("p", { cls: "empty" }, "사건이나 자산, 관계선을 고르면 근거가 여기에 나옵니다.")); fill(proof);
  }
  // One selection at a time: an incident, an asset or a relation.
  function choose(target, scroll = true) {
    pick = target.type === "incident" ? `incident:${target.id}` : `${target.type}:${target.type === "node" ? target.item.id : target.item.key}`;
    remember(); mark();
    (target.type === "incident" ? incident(target.id) : relation(target));
    if (scroll && !wide()) detail.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  const guard = async (promise, mine) => { const found = await promise.catch((error) => { notice(explain(error)); return null; }); return mine === picked && current() ? found : null; };
  const failed = () => fill(proof, h("p", { cls: "error" }, "불러오지 못했습니다. 다시 골라 주십시오."));

  async function incident(id) {
    const mine = ++picked, d = await guard(api(`incidents/${id}`), mine);
    if (!d) return;
    if (d.moved_to) return choose({ type: "incident", id: d.moved_to }, false);
    const server = d.assets[d.incident.server], node = holo.nodes.find((n) => n.ips.includes(d.incident.server));
    holo.select(node ? { type: "node", key: node.id } : null, false);
    const sum = (key) => num(d.members.reduce((n, m) => n + m[key], 0)), open = d.candidates.filter((c) => !c.unrelated).length;
    heading(`사건 #${id} ${server?.name || d.incident.server}`, server?.role || "자산 목록에 없음", stateMark(d.incident), h("a", { cls: "act button", href: `#/incident/${id}` }, d.incident.state === "new" ? "조사 시작" : "사건 열기"));
    const activities = [...d.activities].sort((a, b) => b.level - a.level || b.n - a.n);
    fill(facts, h("p", { cls: "small" }, `${span(d.begin, d.end)}, 경보 ${sum("alerts")}건, 사본 추정 ${sum("copies")}건`), d.reasons.length > 0 && reasonList(d.reasons),
      h("p", { cls: "small soft" }, `질문 ${num(Object.keys(d.answers).length)}/${shared.overview.labels.questions.length}개 답함${open ? `, 검토할 연결 후보 ${num(open)}개` : ""}`),
      detections(activities, (a) => { const q = { rule: a.rule_id, text: a.rule_text, location: a.location, member: a.incident }; return evidence((offset) => api(`incidents/${id}/alerts?${query({ ...q, offset })}`)); }));
  }
  async function relation({ type, item }) {
    const mine = ++picked, at = new Map(data.nodes.map((n) => [n.id, n]));
    const found = await guard(api(type === "node" ? `graph/node?${query({ key: item.id, ...scope() })}` : `graph/edge?${query({ kind: item.kind, a: item.a, b: item.b, ...scope() })}`), mine);
    if (!found) return;
    heading(type === "node" ? item.label : `${at.get(item.a).label} · ${at.get(item.b).label}`, type === "node" ? item.role : label("relations", item.kind), h("button", { type: "button", cls: "plain", onclick: () => holo.select(null) }, "닫기"));
    fill(facts, about(type, item, found, at),
      detections(found.detections, (d) => evidence(async () => ({ total: d.n, items: [{ id: d.sample }], sample: true })), found.kinds),
      type === "node" && [h("h3", {}, "기록된 관계"), relationList(data, item.id, (t) => holo.select(t))], related(type, item, found));
    if (!found.detections.length) fill(proof, h("p", { cls: "empty" }, "이 조건에서 경보가 없습니다. 활동이 없었다는 뜻은 아닙니다."));
  }
  function detections(items, open, kinds = items.length) {
    const buttons = items.map((d) => h("button", { type: "button", "aria-pressed": "false", onclick: () => use(d) }, levelMark(d.level),
      h("span", {}, d.rule_text, h("span", { cls: "small soft" }, `${d.server ? `${serverName(d.server)} ` : ""}${d.location.replace("/var/log/", "")}`)), h("b", {}, num(d.n))));
    const use = (d) => { buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(items[i] === d))); open(d); };
    if (items.length) use(items[0]);
    return [h("h3", {}, kinds > items.length ? `탐지 ${num(kinds)}종 중 등급이 높은 ${items.length}종` : `탐지 ${num(kinds)}종`), h("div", { cls: "picks" }, buttons)];
  }
  // The recorded alert and where its raw line is, one at a time.
  let reading = 0;
  async function evidence(page) {
    fill(proof, h("p", { cls: "empty" }, "원문을 불러오는 중"));  // never leave the previous item's line beside a new one
    const mine = picked, run = ++reading, fresh = () => mine === picked && run === reading && current();
    const got = await page(0).catch(() => null); if (!fresh()) return; if (!got) return failed();
    const go = async (i) => {
      if (i >= got.items.length) { const next = await page(got.items.length).catch(() => null); if (!fresh()) return; if (!next?.items.length) return failed(); got.items.push(...next.items); }
      const a = await api(`alerts/${got.items[i].id}`).catch(() => null);
      if (!fresh()) return; if (!a) return failed();
      const line = a.source.line, move = (text, to) => h("button", { type: "button", disabled: to < 0 || to >= got.total, onclick: () => go(to) }, text);
      fill(proof, h("div", { cls: "row between" }, h("h3", {}, "경보 원문"), got.sample ? h("span", { cls: "small soft" }, `${num(got.total)}건 중 처음 기록`) : h("div", { cls: "row pager" }, h("span", { cls: "small soft" }, `${num(i + 1)} / ${num(got.total)}`), move("이전", i - 1), move("다음", i + 1))),
        h("pre", { tabindex: 0, "aria-label": "로그 원문" }, a.full_log || a.raw),
        h("dl", { cls: "fields" }, [["시각", `${full(a.ts)} UTC`], ["출발지", a.src_ip ? serverName(a.src_ip) === a.src_ip ? a.src_ip : `${serverName(a.src_ip)} ${a.src_ip}` : "기록 없음"], ["계정", a.accounts.filter(Boolean).join(" → ") || "기록 없음"],
          ["규칙", `${a.rule_id}, 등급 ${a.level}`], ["경보 위치", `경보 파일 ${a.line_no}행, ${a.location}`], ["원본 로그", line ? `${line.path} ${line.no}행` : a.full_log ? RAW[a.source.state] : "경보에 원문이 없어 대조할 수 없음"]].map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
        line && h("a", { cls: "more", href: `#/logs?${query({ server: a.server, log: line.log, begin: Math.floor(a.ts) - 300, end: Math.floor(a.ts) + 300 })}` }, "원본 로그에서 앞뒤 5분 보기"));
    };
    if (got.items.length) go(0);
  }

  // ---- 오른쪽: 먼저 볼 사건 ----
  const cards = h("ol", { cls: "first scroll", tabindex: 0, "aria-label": "먼저 볼 사건" }), reasonPick = h("select", { id: "first-reason", "aria-label": "먼저 볼 이유", onchange: (e) => { reason = e.target.value; reload(); } });
  const allCases = h("a", { cls: "more" });
  function drawCases() {
    fill(reasonPick, h("option", { value: "" }, "모든 이유"), Object.entries(SHORT).map(([key, text]) => h("option", { value: key, selected: key === reason }, `${text} (${num(situation.reasons[key])})`)));
    fill(cards, list.items.map((i) => h("li", { "data-pick": `incident:${i.id}` },
      h("button", { type: "button", onclick: () => choose({ type: "incident", id: i.id }) },
        h("span", { cls: "line" }, h("b", {}, `#${i.id}`), h("span", { cls: "clip", title: i.server_name || i.server }, i.server_name || i.server), h("span", { cls: "small soft when" }, full(i.begin).slice(0, 11)), levelMark(i.max_level, i.copy_max_level)),
        h("span", { cls: "line small soft" }, h("span", { cls: "tags" }, i.reasons.map((r) => h("span", { cls: r.key }, SHORT[r.key])), i.state !== "new" && h("span", {}, STATES[i.state])), h("span", {}, `${num(i.alerts)}건`))))),
      !list.items.length && h("li", { cls: "empty" }, "조건에 맞는 사건이 없습니다."));
    allCases.href = `#/queue?${query({ ...scope(), reason })}`; allCases.textContent = `대기열에서 ${num(list.total)}개 보기`;
  }
  function mark() {
    for (const li of cards.querySelectorAll("[data-pick]")) li.firstChild.setAttribute("aria-pressed", String(li.dataset.pick === pick));
    for (const b of assets.querySelectorAll("[data-pick]")) b.setAttribute("aria-pressed", String(b.dataset.pick === pick));
  }

  // ---- 왼쪽: 전체 상황 ----
  const total = h("b", { cls: "big" }), states = h("ul", { cls: "states" }), levels = h("ul", { cls: "levels" }), assets = h("ul", { cls: "assets scroll", tabindex: 0, "aria-label": "자산별 경보" }), strip = h("dl", { cls: "glass strip" });
  const bar = (value, all, cls = "") => h("svg", { cls: `meter ${cls}`, viewBox: "0 0 100 4", preserveAspectRatio: "none", "aria-hidden": "true" }, h("rect", { width: 100, height: 4, cls: "track" }), h("rect", { width: all ? value / all * 100 : 0, height: 4 }));
  function drawSituation() {
    const { alerts } = situation, link = (more) => `#/queue?${query({ ...scope(), ...more })}`;
    total.textContent = num(alerts.analyzed);
    fill(strip, [["사건", situation.incidents], ["원본 경보", alerts.raw], ["사본 추정", alerts.copies]].map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, num(v)))));
    fill(states, Object.entries(STATES).map(([key, text]) => h("li", {}, h("a", { href: link({ state: key }) }, h("b", {}, num(situation.states[key])), h("span", {}, text)))));
    fill(levels, [10, 7, 5].map((at) => h("li", {}, h("a", { href: link({ level: at }) }, h("span", {}, `등급 ${at} 이상`), bar(situation.levels[at], situation.incidents, at >= 7 ? "high" : ""), h("b", {}, num(situation.levels[at]))))));
    const rows = data.nodes.filter((n) => n.alerts).sort((a, b) => b.alerts - a.alerts), most = rows[0]?.alerts;
    fill(assets, rows.map((n) => h("li", {}, h("button", { type: "button", "data-pick": `node:${n.id}`, onclick: () => holo.select({ type: "node", key: n.id }) },
      h("span", { cls: "clip", title: n.label }, n.label), h("span", { cls: "small high-count" }, n.high ? `7 이상 ${num(n.high)}` : ""), h("b", {}, num(n.alerts)), bar(n.alerts, most)))), !rows.length && h("li", { cls: "empty" }, "이 조건에 경보가 없습니다."));
  }

  // ---- 공통 필터 ----
  const chart = timeline(situation.series, { onRange: (next) => { [filter.begin, filter.end] = next ? [next[0], next[1] - 0.001] : [null, null]; reload(); } });
  const days = dayButtons(situation.series, chart), hits = h("span", { cls: "small soft", role: "status" });
  const servers = h("select", { id: "common-server", onchange: (e) => { filter.server = e.target.value; reload(); } }, h("option", { value: "" }, "전체 서버"), overview.servers.map((s) => h("option", { value: s.ip, selected: s.ip === filter.server }, s.name || s.ip)));
  const find = h("input", { type: "search", id: "common-find", placeholder: "자산, IP, 계정", "aria-label": "자산 찾기",
    oninput: (e) => { const n = holo.find_text(e.target.value); hits.textContent = n === null ? "" : `${n}곳`; },
    onkeydown: (e) => { if (e.key !== "Enter") return; const g = holo.matches(); if (g.length === 1) holo.select({ type: "node", key: g[0] }); } });
  const reset = h("button", { type: "button", onclick: () => { filter.server = reason = servers.value = find.value = ""; holo.find_text(""); hits.textContent = ""; chart.set(null, true); } }, "초기화");
  async function reload() {
    const mine = ++turn; remember(); columns.setAttribute("aria-busy", "true");
    try {
      const next = await load();
      if (mine !== turn || !current()) return;
      [situation, data, list] = next; chart.update(situation.series); draw(); announce(`사건 ${situation.incidents}개, 경보 ${situation.alerts.analyzed}건`);
      restore();
    } catch (error) { if (mine === turn) notice(explain(error)); }
    if (mine === turn) columns.removeAttribute("aria-busy");
  }
  function draw() { drawCases(); drawSituation(); redraw(); mark(); }
  // Keep the selection if it still exists under the new filter; otherwise take the first incident.
  function restore() {
    const at = pick.indexOf(":"), type = pick.slice(0, at), key = pick.slice(at + 1);
    if (type === "incident" && list.items.some((i) => String(i.id) === key)) return choose({ type, id: Number(key) }, false);
    if (type === "node" || type === "edge") { const item = holo.find({ type, key }); if (item) { holo.select({ type, key }, false); holo.svg.classList.remove("marked"); return choose({ type, item }, false); } }
    list.items.length ? choose({ type: "incident", id: list.items[0].id }, false) : (holo.select(null, false), close());
  }

  const middle = h("div", { cls: "column centre-column" }, strip, stage, splitter(() => middle), detail);
  const columns = h("div", { cls: "columns" },
    h("div", { cls: "column left" },
      h("section", { cls: "glass panel", "aria-label": "시간대별 경보" }, head("시간대별 경보", h("span", { cls: "small soft" }, h("span", { cls: "key low" }, "등급 0–6"), " ", h("span", { cls: "key high" }, "7 이상"))), h("p", {}, total, h("span", { cls: "small soft" }, " 분석 대상 (원본에서 사본 제외)")), chart.root, chart.readout),
      h("section", { cls: "glass panel", "aria-label": "사건 상태와 등급" }, head("사건 상태와 등급"), h("div", { cls: "scroll" }, states, levels)),
      h("section", { cls: "glass panel", "aria-label": "자산별 경보" }, head("자산별 경보"), assets)),
    middle,
    h("div", { cls: "column right" },
      h("section", { cls: "glass panel", "aria-label": "먼저 볼 사건" }, head("먼저 볼 사건", reasonPick), cards, h("div", { cls: "row between foot-row" }, allCases, h("span", { cls: "small soft" }, "위험 점수 아님"))),
      coverage(situation.coverage)));
  $("tools").replaceChildren(h("div", { cls: "glass capsule common", role: "group", "aria-label": "공통 필터" }, h("span", { cls: "small soft" }, "기간 (UTC)"), days, h("label", { cls: "row" }, h("span", { cls: "small soft" }, "서버"), servers), h("div", { cls: "find" }, find, hits), reset));
  draw();
  show(h("div", { cls: "dash", onkeydown: (e) => { if (e.key !== "Escape") return; if (stage.classList.contains("large")) enlarge(false); else if (holo.selected) holo.select(null); } },
    h("h1", { cls: "sr" }, "관제 현황"),
    columns));
  if (filter.begin) chart.set([filter.begin, Math.round(filter.end + .001)], false);
  restore();
}

// Share of the height between the graph and the details. Kept for this browser only.
function splitter(column) {
  const KEY = "soc-split", read = () => { try { return Number(localStorage.getItem(KEY)) || 62; } catch { return 62; } };
  let value = read();
  const bar = h("div", { cls: "splitter", role: "separator", tabindex: 0, "aria-orientation": "horizontal", "aria-label": "그래프와 상세 분석의 높이", "aria-valuemin": 35, "aria-valuemax": 80 });
  const set = (next, save = true) => {
    value = Math.min(80, Math.max(35, next)); bar.setAttribute("aria-valuenow", Math.round(value));
    column().style.setProperty("--upper", `${value}fr`); column().style.setProperty("--under", `${100 - value}fr`);
    if (save) try { localStorage.setItem(KEY, value); } catch { /* private window: keep it for this page only */ }
  };
  bar.addEventListener("pointerdown", (e) => { bar.setPointerCapture(e.pointerId); e.preventDefault(); bar.focus(); });
  bar.addEventListener("pointermove", (e) => {
    if (!bar.hasPointerCapture(e.pointerId)) return;
    const top = bar.previousSibling.getBoundingClientRect().top, bottom = bar.nextSibling.getBoundingClientRect().bottom;
    set((e.clientY - top) / (bottom - top) * 100);
  });
  bar.addEventListener("keydown", (e) => { const by = { ArrowUp: -4, ArrowDown: 4 }[e.key]; if (by) { e.preventDefault(); set(value + by); } });
  bar.addEventListener("dblclick", () => set(62));
  queueMicrotask(() => set(value, false));
  return bar;
}

function about(type, item, found, at) {
  const a = at.get(item.a), b = at.get(item.b);
  return [
    type === "node" && h("p", { cls: "small" }, [item.ips.join(", "), item.members && `주소 ${num(item.members)}개`, `관련 경보 ${num(found.total)}건`].filter(Boolean).join(", ")),
    item.shared && h("p", { cls: "why" }, "여러 사용자가 공유하는 주소입니다. 이 주소만으로 사람을 특정할 수 없습니다."),
    type === "node" && !item.listed && item.kind === "unknown" && h("p", { cls: "why" }, "자산 목록에 없는 내부 대역 주소입니다."),
    type === "edge" && item.kind === "packet" && h("p", { cls: "small" }, `${a.label}에서 나온 패킷 ${num(found.a_to_b)}건, ${b.label}에서 나온 패킷 ${num(found.b_to_a)}건. 패킷 방향이며 누가 연결을 시작했는지는 알 수 없습니다.`),
    type === "edge" && item.kind === "record" && h("p", { cls: "small" }, `${num(found.a_to_b ? found.a_to_b : found.b_to_a)}건에서 ${(found.a_to_b ? a : b).label}이 ${(found.a_to_b ? b : a).label}의 로그에 출발지로 기록되었습니다.`)];
}
function related(type, item, found) {
  const server = type === "node" && item.ips.find((ip) => shared.overview.servers.some((s) => s.ip === ip));
  return [h("h3", {}, `관련 사건 ${num(found.incident_count)}개`), h("ul", { cls: "chips" }, found.incidents.map((i) => h("li", {}, h("a", { href: `#/incident/${i.id}` }, `#${i.id}`, h("span", {}, ` ${num(i.n)}건`))))),
    type === "node" && item.ips.length > 0 && h("div", { cls: "row" }, h("a", { cls: "more", href: `#/queue?${query({ q: item.ips[0] })}` }, "대기열에서 보기"), server && h("a", { cls: "more", href: `#/logs?${query({ server })}` }, "원본 로그 보기"))];
}

// Used by the incident page, where the list and the relations share one sheet.
export function panel(type, item, found, at, graph, onPick, onClose) {
  return [
    h("div", { cls: "row between" }, h("h2", {}, type === "node" ? item.label : `${at.get(item.a).label} · ${at.get(item.b).label}`), h("button", { type: "button", cls: "plain", onclick: onClose }, "닫기")),
    type === "node" ? h("p", { cls: "small soft" }, item.role) : h("p", { cls: "small" }, h("i", { cls: `swatch ${item.kind}` }), label("relations", item.kind)),
    about(type, item, found, at),
    h("h3", {}, `근거가 된 탐지 ${num(found.kinds)}종`),
    h("ul", { cls: "detections" }, found.detections.map((d) => h("li", {}, levelMark(d.level), h("div", {}, h("span", {}, d.rule_text), h("span", { cls: "small soft" }, `${serverName(d.server)} ${d.location.replace("/var/log/", "")}, ${full(d.first)}`)), h("b", {}, num(d.n))))),
    found.kinds > found.detections.length && h("p", { cls: "small soft" }, `등급이 높은 ${found.detections.length}종만 표시`),
    type === "node" && [h("h3", {}, "기록된 관계"), relationList(graph, item.id, onPick)],
  ].flat(3).filter(Boolean);
}

// ---- 로그 관측 상태 ----
function matrix(coverage, compact) {
  return h("table", { cls: `matrix ${compact ? "compact" : ""}` },
    h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "서버"), coverage.groups.map((g) => h("th", { scope: "col" }, compact ? { vpn: "VPN", ids: "탐지" }[g.key] || g.text : g.text)))),
    h("tbody", {}, coverage.rows.map((r) => h("tr", {}, h("th", { scope: "row", title: r.name }, r.name), coverage.groups.map((g) => {
      const c = r.cells[g.key], text = `${r.name} ${g.text}: 경보 ${num(c.alerts)}건, ${CELLS[c.state]}${c.lines ? ` ${num(c.lines)}줄` : ""}`;
      const body = compact ? [h("i", { cls: `mark ${c.state}`, "aria-hidden": "true" }), h("span", { cls: "sr" }, CELLS[c.state])]
        : [h("b", {}, c.alerts || c.state !== "not_collected" ? num(c.alerts) : "–"), " ", h("span", { cls: `mark ${c.state}` }, CELLS[c.state])];
      return h("td", { title: text }, ["held", "part"].includes(c.state) ? h("a", { href: `#/logs?${query({ server: r.server, log: c.log })}` }, body, h("span", { cls: "sr" }, `, ${r.name} ${g.text} 원본 로그 열기`)) : h("div", {}, body));
    })))));
}
function coverage(data) {
  const open = () => {
    const dialog = h("dialog", { cls: "broad", "aria-labelledby": "cover-title" }, h("div", { cls: "row between" }, h("h2", { id: "cover-title" }, "로그 관측 상태"), h("button", { type: "button", onclick: () => dialog.close() }, "닫기")),
      h("p", { cls: "small soft" }, "숫자는 전체 기간의 경보 수입니다. 경보가 0이어도 활동이 없었다는 뜻은 아닙니다."), h("div", { cls: "tablewrap", tabindex: 0, role: "region", "aria-label": "서버별 관측 상태 표" }, matrix(data, false)));
    dialog.addEventListener("close", () => dialog.remove()); document.body.append(dialog); dialog.showModal();
  };
  return h("section", { cls: "glass panel", "aria-label": "로그 관측 상태" }, head("로그 관측 상태", h("button", { type: "button", onclick: open }, "경보 수와 함께 보기")),
    h("div", { cls: "scroll", tabindex: 0, role: "region", "aria-label": "서버별 원문 보유 상태" }, matrix(data, true)),
    h("ul", { cls: "legend" }, Object.entries(CELLS).filter(([key]) => data.rows.some((r) => Object.values(r.cells).some((c) => c.state === key))).map(([key, text]) => h("li", { cls: `mark ${key}` }, text))));
}
