// The overview answers "what first, and why". Reading order on one desktop screen: choose an incident on
// the left, see its recorded relations in the centre, check the evidence and what is still open on the right.
import { h, fill, num, span, full, api, explain, notice, announce, show, shared, query, label, STATES, levelMark, stateMark, reasonList, serverName } from "./ui.js";
import { Hologram, relationList, KINDS } from "./graph.js";
import { timeline, dayButtons } from "./charts.js";
import { SHORT } from "./queue.js";

const FIRST = 4;  // detections shown before "more"
let rawOpen = false;  // once opened, the raw text stays open for the next alerts
const CELLS = { held: "원문 있음", part: "원문 일부", not_held: "원문 없음", not_collected: "자료에 없음", unknown: "알 수 없음" };
const RAW = { held: "같은 내용의 원문 줄을 찾지 못함", not_held: "이 컴퓨터에 원문 없음", not_collected: "자료에 수집되지 않음", unknown: "수집 여부를 알 수 없음" };
const wide = () => matchMedia("(min-width: 1180px)").matches;
const head = (title, ...more) => h("div", { cls: "head" }, h("h2", {}, title), ...more);

export async function showOverview(params, current) {
  const filter = { server: params.get("server") || "", state: params.get("state") || "", begin: Number(params.get("begin")) || null, end: Number(params.get("end")) || null };
  const scope = () => { const { state, ...rest } = filter; return rest; };
  const load = () => Promise.all([api(`situation?${query(scope())}`), api(`graph?${query(scope())}`), api(`incidents?${query({ ...filter, reason })}`)]);
  let reason = params.get("reason") || "", pick = params.get("pick") || "", turn = 0, picked = 0, back = null;
  let [situation, data, list] = await load();
  if (!current()) return;
  document.title = "관제 현황 - Security Log Workbench";
  const { overview } = shared, options = { accounts: false, silent: false, kinds: new Set(["packet", "record", "account", "switch"]) };

  // Filters and the selection stay in the address, so "back" returns to the same view.
  const remember = () => { const q = query({ ...filter, reason, pick }); history.replaceState(null, "", `#/${q ? `?${q}` : ""}`); shared.last = shared.from = location.hash; };

  // ---- 중앙: 관계 그래프 ----
  const holo = new Hologram({ label: "경보에 기록된 자산 관계", insets: () => ({ top: stage.clientWidth < 560 ? 84 : 44, bottom: 26 }), onSelect: (s) => (s ? choose(s) : leave()) });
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
  const focus = h("span", { cls: "focus" });
  const stage = h("section", { cls: "glass panel stage", "aria-label": "자산 관계" }, holo.root, head("자산 관계", menu, holo.controls), nothing,
    h("p", { cls: "caption" }, h("span", {}, "경보로 만든 조사 그래프. 실제 배선이나 공격 경로가 아닙니다."), focus));
  function enlarge(on) { stage.classList.toggle("large", on); large.setAttribute("aria-pressed", String(on)); large.textContent = on ? "원래 크기" : "크게 보기"; large.focus(); }

  // ---- 오른쪽: 고른 대상. 이유, 관찰된 탐지와 근거, 관측 상태 순서이고 남은 확인은 항상 보인다 ----
  const title = h("div", { cls: "head" }), facts = h("div", { cls: "scroll", tabindex: 0, role: "region", "aria-label": "이유와 근거" }), proof = h("div", { cls: "proof", role: "group", "aria-label": "경보 근거" }), next = h("div", { cls: "next" });
  const detail = h("section", { cls: "glass panel read analysis", "aria-label": "고른 대상의 상세" }, title, facts, next);
  const heading = (text, small, ...actions) => fill(title, h("div", { cls: "who" }, h("h2", {}, text), small && h("p", { cls: "small soft" }, small)), h("div", { cls: "row actions" }, actions));
  // Closing an asset or a relation returns to the incident that was being read.
  const leave = () => (back && list.items.some((i) => i.id === back) ? choose({ type: "incident", id: back }, false) : close());
  function close() {
    pick = ""; picked++; remember(); mark(); focus.textContent = ""; next.hidden = true;
    heading("상세"); fill(facts, h("p", { cls: "empty" }, "사건이나 자산, 관계선을 고르면 근거가 여기에 나옵니다."));
  }
  // One selection at a time: an incident, an asset or a relation.
  function choose(target, scroll = true) {
    pick = target.type === "incident" ? `incident:${target.id}` : `${target.type}:${target.type === "node" ? target.item.id : target.item.key}`;
    remember(); mark();
    // Never leave the previous item's evidence beside a new selection while the new one loads.
    heading(target.type === "incident" ? `사건 #${target.id}` : target.type === "node" ? target.item.label : label("relations", target.item.kind));
    next.hidden = true; proof.remove(); fill(facts, h("p", { cls: "empty" }, "불러오는 중"));
    (target.type === "incident" ? incident(target.id) : relation(target));
    if (scroll && !wide()) detail.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  const guard = async (promise, mine) => { const found = await promise.catch((error) => { notice(explain(error)); if (mine === picked && current()) lost(); return null; }); return mine === picked && current() ? found : null; };
  const lost = () => fill(facts, h("p", { cls: "error" }, "불러오지 못했습니다. 다시 골라 주십시오."));
  const failed = () => fill(proof, h("p", { cls: "error" }, "불러오지 못했습니다. 다시 골라 주십시오."));

  async function incident(id) {
    const mine = ++picked, found = await guard(Promise.all([api(`incidents/${id}`), api(`graph?${query({ incident: id })}`)]), mine);
    if (!found) return;
    const [d, own] = found;
    if (d.moved_to) return choose({ type: "incident", id: d.moved_to }, false);
    const server = d.assets[d.incident.server], node = holo.nodes.find((n) => n.ips.includes(d.incident.server));
    back = id;
    holo.select(node ? { type: "node", key: node.id } : null, false, new Set(own.edges.map((e) => `${e.kind}|${e.a}|${e.b}`)));
    focus.textContent = own.edges.length ? `밝은 선: 사건 #${id}의 경보에 기록된 관계` : `사건 #${id}의 경보에는 다른 자산과의 관계가 없습니다.`;
    const sum = (key) => num(d.members.reduce((n, m) => n + m[key], 0)), open = d.candidates.filter((c) => !c.unrelated).length, first = d.evaluation.open_items.find((i) => i.required);
    const left = d.evaluation.open_items.filter((i) => i.required).length, done = ["closed", "handed_off"].includes(d.incident.state);
    heading(`사건 #${id} ${server?.name || d.incident.server}`, `${server?.role || "자산 목록에 없음"}, ${span(d.begin, d.end)}`, stateMark(d.incident));
    const activities = [...d.activities].sort((a, b) => b.level - a.level || b.n - a.n);
    fill(facts, h("h3", {}, "먼저 볼 이유"), reasonList(d.reasons),
      detections(activities, (a) => { const q = { rule: a.rule_id, text: a.rule_text, location: a.location, member: a.incident }; return evidence((offset) => api(`incidents/${id}/alerts?${query({ ...q, offset })}`)); }, activities.length, `경보 ${sum("alerts")}건, 사본 추정 ${sum("copies")}건`),
      seen(situation.coverage, d.incident.server));
    next.hidden = false;
    fill(next, h("div", {}, done ? h("p", {}, `${STATES[d.incident.state]}된 사건입니다.`) : [
      h("p", { cls: "open-items" }, left ? `아직 확인하지 않음: 필수 질문 ${num(left)}개${open ? `, 연결 후보 ${num(open)}개` : ""}` : open ? `검토할 연결 후보 ${num(open)}개` : "필수 질문을 모두 확인함"),
      first && h("p", { cls: "small soft" }, `다음 확인: ${first.text}`)]),
      h("a", { cls: "act button", href: `#/incident/${id}` }, d.incident.state === "new" ? "조사 시작" : "사건 열기"));
  }
  async function relation({ type, item }) {
    const mine = ++picked, at = new Map(data.nodes.map((n) => [n.id, n]));
    const found = await guard(api(type === "node" ? `graph/node?${query({ key: item.id, ...scope() })}` : `graph/edge?${query({ kind: item.kind, a: item.a, b: item.b, ...scope() })}`), mine);
    if (!found) return;
    heading(type === "node" ? item.label : `${at.get(item.a).label} · ${at.get(item.b).label}`, type === "node" ? item.role : label("relations", item.kind), h("button", { type: "button", onclick: () => holo.select(null) }, back ? `사건 #${back}로 돌아가기` : "닫기"));
    next.hidden = true; focus.textContent = "밝은 선: 고른 대상의 기록된 관계";
    fill(facts, about(type, item, found, at),
      detections(found.detections, (d) => evidence(async () => ({ total: d.n, items: [{ id: d.sample }], sample: true })), found.kinds),
      type === "node" && [h("h3", {}, "기록된 관계"), relationList(data, item.id, (t) => holo.select(t))], related(type, item, found));
    if (!found.detections.length) facts.append(proof), fill(proof, h("p", { cls: "empty" }, "이 조건에서 경보가 없습니다. 활동이 없었다는 뜻은 아닙니다."));
  }
  function detections(items, open, kinds = items.length, note = "") {
    const buttons = items.map((d) => h("button", { type: "button", "aria-pressed": "false", onclick: () => use(d) }, levelMark(d.level),
      h("span", {}, d.rule_text, h("span", { cls: "small soft" }, `${d.server ? `${serverName(d.server)} ` : ""}${d.location.replace("/var/log/", "")}`)), h("b", {}, `${num(d.n)}건`)));
    // The evidence opens right under the detection it belongs to.
    const use = (d) => { buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(items[i] === d))); buttons[items.indexOf(d)].after(proof); open(d); };
    if (items.length) queueMicrotask(() => use(items[0]));
    const more = buttons.slice(FIRST);
    return [h("div", { cls: "row between" }, h("h3", {}, kinds > items.length ? `탐지 ${num(kinds)}종 중 등급이 높은 ${items.length}종` : `탐지 ${num(kinds)}종`), note && h("span", { cls: "small soft" }, note)),
      h("div", { cls: "picks" }, buttons.slice(0, FIRST), more.length > 0 && h("details", {}, h("summary", {}, `등급이 낮은 ${more.length}종 더 보기`), more))];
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
      fill(proof, h("div", { cls: "row between" }, h("h4", {}, "고른 탐지의 경보"), got.sample ? h("span", { cls: "small soft" }, `${num(got.total)}건 중 처음 기록`) : h("div", { cls: "row pager" }, h("span", { cls: "small soft" }, `${num(i + 1)} / ${num(got.total)}`), move("이전", i - 1), move("다음", i + 1))),
        h("dl", { cls: "fields" }, [["시각", `${full(a.ts)} UTC`], ["출발지", a.src_ip ? serverName(a.src_ip) === a.src_ip ? a.src_ip : `${serverName(a.src_ip)} ${a.src_ip}` : "기록 없음"], ["계정", a.accounts.filter(Boolean).join(" → ") || "기록 없음"],
          ["규칙", `${a.rule_id}, 등급 ${a.level}`], ["경보 위치", `경보 파일 ${a.line_no}행`], ["원본 로그", line ? `${line.path} ${line.no}행` : a.full_log ? RAW[a.source.state] : "경보에 원문이 없어 대조할 수 없음"]].map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
        h("details", { cls: "raw", open: rawOpen, ontoggle: (e) => { rawOpen = e.target.open; } }, h("summary", {}, a.full_log ? "로그 원문" : "경보 전체 (로그 원문 없음)"), h("pre", { tabindex: 0, "aria-label": "로그 원문" }, a.full_log || a.raw)),
        line && h("a", { cls: "more", href: `#/logs?${query({ server: a.server, log: line.log, begin: Math.floor(a.ts) - 300, end: Math.floor(a.ts) + 300 })}` }, "원본 로그에서 앞뒤 5분 보기"));
    };
    if (got.items.length) go(0);
  }

  // ---- 왼쪽: 먼저 볼 사건 ----
  const cards = h("ol", { cls: "first scroll", "aria-label": "먼저 볼 사건" }), reasonPick = h("select", { id: "first-reason", "aria-label": "먼저 볼 이유", onchange: (e) => { reason = e.target.value; reload(); } });
  const allCases = h("a", { cls: "more" }), states = h("div", { cls: "states", role: "group", "aria-label": "사건 상태" });
  // Up and down walk the list and the details follow. Enter on the chosen incident opens it, like a double click.
  // The details stand on the far side of the graph, so the list must not depend on travelling there.
  cards.addEventListener("keydown", (e) => {
    const at = document.activeElement.closest("[data-pick]");
    if (e.key === "Enter" && at?.dataset.pick === pick) { e.preventDefault(); location.hash = `#/incident/${pick.split(":")[1]}`; return; }
    const by = { ArrowUp: -1, ArrowDown: 1 }[e.key], all = [...cards.querySelectorAll("button")], to = by && all[all.indexOf(document.activeElement) + by];
    if (by) e.preventDefault();
    if (to) { to.focus(); to.click(); }
  });
  function drawCases() {
    fill(reasonPick, h("option", { value: "" }, "모든 이유"), Object.entries(SHORT).map(([key, text]) => h("option", { value: key, selected: key === reason }, `${text} (${num(situation.reasons[key])})`)));
    fill(states, Object.entries(STATES).map(([key, text]) => h("button", { type: "button", id: `state-${key}`, "aria-pressed": String(filter.state === key), onclick: () => { filter.state = filter.state === key ? "" : key; reload(); } }, text, h("b", {}, num(situation.states[key])))));
    fill(cards, list.items.map((i) => h("li", { "data-pick": `incident:${i.id}` },
      h("button", { type: "button", title: "위아래 화살표로 이동, 고른 사건에서 Enter 또는 두 번 누르면 조사 화면", onclick: () => pick !== `incident:${i.id}` && choose({ type: "incident", id: i.id }), ondblclick: () => { location.hash = `#/incident/${i.id}`; } },
        h("span", { cls: "line" }, h("b", {}, `#${i.id}`), h("b", { cls: "clip", title: i.server_name || i.server }, i.server_name || i.server), levelMark(i.max_level, i.copy_max_level)),
        h("span", { cls: "tags" }, i.reasons.map((r) => h("span", { cls: r.key }, SHORT[r.key])), i.state !== "new" && h("span", {}, STATES[i.state])),
        h("span", { cls: "line small soft" }, h("span", {}, full(i.begin).slice(0, 11)), h("span", {}, `경보 ${num(i.alerts)}건`))))),
      !list.items.length && h("li", { cls: "empty" }, "조건에 맞는 사건이 없습니다."));
    allCases.href = `#/queue?${query({ ...filter, reason })}`; allCases.textContent = `조건에 맞는 ${num(list.total)}개 전체 보기`;
  }
  function mark() { for (const li of cards.querySelectorAll("[data-pick]")) li.firstChild.setAttribute("aria-pressed", String(li.dataset.pick === pick)); }

  // ---- 위쪽: 분석 범위. 분석 대상이 원본에서 사본 추정을 뺀 수라는 것을 식으로 보인다 ----
  const total = h("b", { cls: "big" }), made = h("p", { cls: "small soft made" });
  function drawSituation() {
    const { alerts } = situation; total.textContent = num(alerts.analyzed);
    fill(made, "원본 ", h("span", {}, num(alerts.raw)), " − 사본 추정 ", h("span", {}, num(alerts.copies)));
  }

  // ---- 공통 필터 ----
  const chart = timeline(situation.series, { onRange: (next) => { [filter.begin, filter.end] = next ? [next[0], next[1] - 0.001] : [null, null]; reload(); } });
  const days = dayButtons(situation.series, chart), hits = h("span", { cls: "small soft", role: "status" });
  const servers = h("select", { id: "common-server", onchange: (e) => { filter.server = e.target.value; reload(); } }, h("option", { value: "" }, "전체 서버"), overview.servers.map((s) => h("option", { value: s.ip, selected: s.ip === filter.server }, s.name || s.ip)));
  const find = h("input", { type: "search", id: "common-find", placeholder: "자산, IP, 계정", "aria-label": "자산 찾기",
    oninput: (e) => { const n = holo.find_text(e.target.value); hits.textContent = n === null ? "" : `${n}곳`; },
    onkeydown: (e) => { if (e.key !== "Enter") return; const g = holo.matches(); if (g.length === 1) holo.select({ type: "node", key: g[0] }); } });
  const reset = h("button", { type: "button", onclick: () => { filter.server = filter.state = reason = servers.value = find.value = ""; holo.find_text(""); hits.textContent = ""; chart.set(null, true); } }, "초기화");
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

  const sheet = h("button", { type: "button", id: "sheet", onclick: () => totals(situation, data, (key) => holo.select({ type: "node", key })) }, "집계와 관측 상태");
  const columns = h("div", { cls: "columns" },
    h("section", { cls: "glass panel read cases", "aria-label": "먼저 볼 사건" }, head("먼저 볼 사건", reasonPick), states, cards, h("div", { cls: "row between foot-row" }, allCases, h("span", { cls: "small soft" }, "이유가 많은 순. 위험 점수 아님"))),
    stage, splitter(() => columns), detail);
  const strip = h("section", { cls: "glass strip", "aria-label": "분석 범위" },
    h("div", { cls: "scope" }, h("p", {}, h("span", { cls: "small soft" }, "분석 대상 경보"), " ", total), made, sheet),
    h("div", { cls: "common", role: "group", "aria-label": "공통 필터" }, h("span", { cls: "small soft" }, "기간 (UTC)"), days, h("label", { cls: "row" }, h("span", { cls: "small soft" }, "서버"), servers), h("div", { cls: "find" }, find, hits), reset),
    h("div", { cls: "when-strip" }, chart.root, h("div", { cls: "row between" }, chart.readout, h("span", { cls: "small soft keys" }, h("span", { cls: "key low" }, "등급 0–6"), " ", h("span", { cls: "key high" }, "등급 7 이상")))));
  draw();
  show(h("div", { cls: "dash", onkeydown: (e) => { if (e.key !== "Escape") return; if (stage.classList.contains("large")) enlarge(false); else if (holo.selected && !pick.startsWith("incident")) holo.select(null); } },
    h("h1", { cls: "sr" }, "관제 현황"), strip, columns));
  if (filter.begin) chart.set([filter.begin, Math.round(filter.end + .001)], false);
  restore();
}

// Share of the width between the graph and the details. Kept for this browser only.
function splitter(column) {
  const KEY = "soc-split-side", DEFAULT = 57, read = () => { try { return Number(localStorage.getItem(KEY)) || DEFAULT; } catch { return DEFAULT; } };
  let value = read();
  const bar = h("div", { cls: "splitter", role: "separator", tabindex: 0, "aria-orientation": "vertical", "aria-label": "그래프와 상세의 너비", "aria-valuemin": 35, "aria-valuemax": 70 });
  const set = (next, save = true) => {
    value = Math.min(70, Math.max(35, next)); bar.setAttribute("aria-valuenow", Math.round(value));
    // 79 of 100 parts: the list of incidents has the other 21. Plain fr values, because Chromium rejects fr inside calc().
    column().style.setProperty("--graph", `${value * .79}fr`); column().style.setProperty("--detail", `${(100 - value) * .79}fr`);
    if (save) try { localStorage.setItem(KEY, value); } catch { /* private window: keep it for this page only */ }
  };
  bar.addEventListener("pointerdown", (e) => { bar.setPointerCapture(e.pointerId); e.preventDefault(); bar.focus(); });
  bar.addEventListener("pointermove", (e) => {
    if (!bar.hasPointerCapture(e.pointerId)) return;
    const left = bar.previousSibling.getBoundingClientRect().left, right = bar.nextSibling.getBoundingClientRect().right;
    set((e.clientX - left) / (right - left) * 100);
  });
  bar.addEventListener("keydown", (e) => { const by = { ArrowLeft: -4, ArrowRight: 4 }[e.key]; if (by) { e.preventDefault(); set(value + by); } });
  bar.addEventListener("dblclick", () => set(DEFAULT));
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
function matrix(coverage) {
  return h("table", { cls: "matrix" },
    h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "서버"), coverage.groups.map((g) => h("th", { scope: "col" }, g.text)))),
    h("tbody", {}, coverage.rows.map((r) => h("tr", {}, h("th", { scope: "row", title: r.name }, r.name), coverage.groups.map((g) => {
      const c = r.cells[g.key], text = `${r.name} ${g.text}: 경보 ${num(c.alerts)}건, ${CELLS[c.state]}${c.lines ? ` ${num(c.lines)}줄` : ""}`;
      const body = [h("b", {}, c.alerts || c.state !== "not_collected" ? num(c.alerts) : "–"), " ", h("span", { cls: `mark ${c.state}` }, CELLS[c.state])];
      return h("td", { title: text }, ["held", "part"].includes(c.state) ? h("a", { href: `#/logs?${query({ server: r.server, log: c.log })}` }, body, h("span", { cls: "sr" }, `, ${r.name} ${g.text} 원본 로그 열기`)) : h("div", {}, body));
    })))));
}
// What could have been seen on this server at all. Read together with the evidence, not as a separate chart.
function seen(coverage, server) {
  const row = coverage.rows.find((r) => r.server === server); if (!row) return h("p", { cls: "why" }, "자산 목록에 없는 서버라서 어떤 로그가 있는지 알 수 없습니다.");
  const groups = Object.keys(CELLS).map((state) => [state, coverage.groups.filter((g) => row.cells[g.key].state === state)]).filter(([, g]) => g.length);
  return [h("h3", {}, "이 서버의 원본 로그"), h("dl", { cls: "fields seen" }, groups.map(([state, found]) => [h("dt", { cls: `mark ${state}` }, CELLS[state]),
    h("dd", {}, found.map((g, i) => [i > 0 && ", ", ["held", "part"].includes(state) ? h("a", { href: `#/logs?${query({ server, log: row.cells[g.key].log })}` }, g.text) : g.text]))])),
    h("p", { cls: "small soft" }, "원문이 없는 로그에서는 경보가 없어도 활동이 없었다고 말할 수 없습니다.")];
}
// Everything that does not change with the selected incident: one sheet, opened when needed.
function totals(situation, data, onPick) {
  const { source } = shared.overview, rows = data.nodes.filter((n) => n.alerts).sort((a, b) => b.alerts - a.alerts);
  const dialog = h("dialog", { cls: "broad", "aria-labelledby": "totals-title" }, h("div", { cls: "row between" }, h("h2", { id: "totals-title" }, "집계와 관측 상태"), h("button", { type: "button", onclick: () => dialog.close() }, "닫기")),
    h("h3", {}, "로그 관측 상태"), h("p", { cls: "small soft" }, "전체 기간 기준입니다. 숫자는 경보 수이고, 0이어도 활동이 없었다는 뜻은 아닙니다."),
    h("div", { cls: "tablewrap", tabindex: 0, role: "region", "aria-label": "서버별 관측 상태 표" }, matrix(situation.coverage)),
    h("h3", {}, "자산별 경보"), h("p", { cls: "small soft" }, "고른 기간과 서버 기준입니다. 경보가 많다고 더 위험하다는 뜻은 아닙니다."),
    h("div", { cls: "tablewrap", tabindex: 0, role: "region", "aria-label": "자산별 경보 표" }, h("table", { cls: "counts" }, h("thead", {}, h("tr", {}, ["자산", "경보", "등급 7 이상", "관련 사건"].map((t) => h("th", { scope: "col" }, t)))),
      h("tbody", {}, rows.map((n) => h("tr", {}, h("th", { scope: "row" }, h("button", { type: "button", cls: "plain", onclick: () => { dialog.close(); onPick(n.id); } }, n.label)), h("td", {}, num(n.alerts)), h("td", {}, num(n.high)), h("td", {}, num(n.incidents))))))),
    h("h3", {}, "사건의 최고 등급"), h("p", {}, [10, 7, 5].map((at) => `등급 ${at} 이상 ${num(situation.levels[at])}개`).join(", ")),
    h("h3", {}, "자료"), h("dl", { cls: "fields" }, [["출처", `${source.name}. ${source.origin}`], ["이용 조건", source.license], ["파일 SHA-256", source.sha256], ["사건으로 묶는 기준", `같은 서버에서 ${source.gap_seconds / 60}분 안에 이어진 경보`], ["사본 추정", "같은 기록으로 보이는 경보. 분석 대상 수에서 빼고 원본은 보존함"]].map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])));
  dialog.addEventListener("close", () => dialog.remove()); document.body.append(dialog); dialog.showModal();
}
