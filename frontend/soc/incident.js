// One incident: timeline, one working area (relations, alerts, raw log) and the questions.
import { $, h, fill, num, iso, day, time, full, span, duration, toInput, fromInput, fromEnd, TIME, api, explain, notice, announce, show, shared, query, label, serverName, levelMark, stateMark, reasonList } from "./ui.js";
import { Hologram, legend } from "./graph.js";
import { panel } from "./overview.js";
import { bars } from "./charts.js";
import { LogExplorer } from "./logs.js";

let view = {};
const FACTS = { server: "같은 서버", source: "같은 출발지", account: "같은 계정" };
const TABS = { graph: "관계", alerts: "경보", raw: "원본 로그" };
export const unsaved = () => (view.draft ? view.number : null);
export const forget = () => { view = {}; };

export async function showIncident(number, current) {
  const detail = await api(`incidents/${number}`);
  if (!current()) return;
  if (detail.moved_to) { location.replace(`#/incident/${detail.moved_to}`); return; }
  const { catalog } = await api("raw");
  if (!current()) return;
  const keep = view.number === number ? view : {};
  view = { number, tab: "graph", filter: null, list: null, alert: null, open: null, draft: null, more: false, review: null, held: null, error: "", graph: null, ...keep, detail, catalog };
  document.title = `사건 #${number} - Security Log Workbench`;
  if (!view.holo) buildTools();
  draw(); refreshGraph();
  if (!view.list) await choose(firstActivity(), false);
}

function buildTools() {
  const mine = view;
  view.holo = new Hologram({ label: "이 사건에 기록된 자산 관계", counts: false, insets: () => ({ top: 12, bottom: view.box && !view.box.hidden ? view.holo.root.clientHeight * .46 : 16 }), onSelect: (s) => inspect(s) });
  view.note = h("div", { cls: "scroll", "aria-live": "polite" }); view.box = h("aside", { cls: "glass inspector", "aria-label": "고른 대상", hidden: true }, view.note);
  const servers = [...new Set([...view.detail.members.map((m) => m.server), ...shared.overview.servers.map((s) => s.ip)])];
  view.logs = new LogExplorer({ catalog: view.catalog, servers, incident: view.number, start: { begin: toInput(Math.floor(view.detail.begin) - 3600), end: toInput(Math.floor(view.detail.end) + 3600) },
    onLookup: (r) => { if (view !== mine) return; view.detail.lookups.push({ ...r, rows: undefined }); draw(); },
    onPin: (row) => {
      const line = { ...row, log: view.logs.form.log };
      if (!view.draft) return hold({ line, text: `${line.log} ${line.no}행` });
      addLine(line); draw(); announce(`원본 ${row.no}행을 ${view.open} 근거로 추가했습니다.`);
    } });
}

// Evidence found before a question was opened is held until the analyst says which question it belongs to.
const addLine = (line) => { if (!view.draft.raw_lines.some((x) => x.sha256 === line.sha256 && x.no === line.no)) view.draft.raw_lines.push(line); };
function hold(found) {
  view.held = found; draw(); announce(`${found.text}을 붙일 질문을 고르십시오.`);
  $("held").scrollIntoView({ block: "nearest" }); $("held").focus({ preventScroll: true });
}

// ---- 관계 ----
async function refreshGraph() {
  const mine = view;
  try {
    const graph = await api(`graph?${query({ incident: view.number })}`);
    if (view !== mine) return;
    const d = view.detail, place = (ip) => (d.assets[ip] ? `asset:${d.assets[ip].name}` : `ip:${ip}`), lead = place(d.incident.server);
    const need = (ip, n) => {
      const id = place(ip), a = d.assets[ip];
      if (!graph.nodes.some((x) => x.id === id)) graph.nodes.push({ id, label: a?.name || ip, ips: [ip], role: a?.role || "자산 목록에 없는 주소", shared: a?.shared, listed: Boolean(a), zone: a?.zone || "unlisted", kind: a?.kind || "unknown", alerts: n, high: 0, incidents: 1 });
      return id;
    };
    for (const m of d.members) if (m.server !== d.incident.server) graph.edges.push({ kind: "joined", a: lead, b: need(m.server, m.alerts), member: m.id });
    const others = new Map();
    for (const e of d.elsewhere) (others.get(e.server) || others.set(e.server, []).get(e.server)).push(e);
    for (const [ip, found] of others) if (place(ip) !== lead) graph.edges.push({ kind: "candidate", a: lead, b: need(ip, found.reduce((n, e) => n + e.n, 0)), found });
    view.graph = graph; view.holo.setData(graph.nodes, graph.edges);
  } catch (error) { notice(explain(error)); }
}
async function inspect(s) {
  const mine = view, d = view.detail, done = ["closed", "handed_off"].includes(d.incident.state);
  if (!s) { view.box.hidden = true; view.holo.fit(true); return; }
  const reveal = () => { const was = view.box.hidden; view.box.hidden = false; view.note.scrollTop = 0; if (was) view.holo.fit(true); };
  const at = new Map(view.graph.nodes.map((n) => [n.id, n])), close = () => view.holo.select(null), item = s.item;
  if (s.type === "edge" && !item.n) {
    const ids = item.kind === "joined" ? [item.member] : [...new Set(item.found.map((e) => e.incident))];
    fill(view.note, h("div", { cls: "row between" }, h("h2", {}, `${at.get(item.a).label} · ${at.get(item.b).label}`), h("button", { type: "button", cls: "plain", onclick: close }, "닫기")),
      h("p", { cls: "small" }, h("i", { cls: `swatch ${item.kind}` }), label("relations", item.kind)),
      h("p", { cls: "small" }, item.kind === "joined" ? "분석가가 함께 조사하기로 한 사건입니다. 원인과 결과라는 뜻은 아닙니다."
        : `같은 출발지 ${[...new Set(item.found.map((e) => serverName(e.src_ip)))].map((x) => d.assets[x]?.name || x).join(", ")}이(가) 앞뒤 1시간 안에 이 서버에도 기록되었습니다. 확인 전의 추정입니다.`),
      ...(item.kind === "candidate" && item.found.some((e) => d.assets[e.src_ip]?.shared) ? [h("p", { cls: "why" }, "공유 주소라서 같은 사람이라는 근거가 되지 않습니다.")] : []),
      h("ul", { cls: "detections" }, ids.map((id) => h("li", { cls: "stacked" }, h("a", { href: `#/incident/${id}` }, `사건 #${id} 열기`), item.kind === "candidate" && linkTools(d, id, done)))));
    reveal();
    return;
  }
  const path = s.type === "node" ? `graph/node?${query({ key: item.id, incident: view.number })}` : `graph/edge?${query({ kind: item.kind, a: item.a, b: item.b, incident: view.number })}`;
  const found = await api(path).catch((error) => { notice(explain(error)); return null; });
  if (!found || view !== mine) return;
  fill(view.note, ...panel(s.type, item, found, at, view.graph, (t) => view.holo.select(t), close)); reveal();
}

// ---- 화면 ----
function draw() {
  const focus = document.activeElement?.id, boxes = () => [...document.querySelectorAll(".alertlist, .work .scroll, .explorer .lines")];
  const scrolled = boxes().map((box) => box.scrollTop), old = view.drawn;
  view.drawn = view.number;
  const d = view.detail, i = d.incident, done = ["closed", "handed_off"].includes(i.state), last = d.decisions.at(-1), server = d.assets[i.server];
  const sum = (key) => num(d.members.reduce((s, m) => s + m[key], 0));
  show(h("div", { cls: "case" },
    h("div", { cls: "who" }, h("p", { cls: "small" }, h("a", { href: shared.from }, /^#\/(queue|logs)/.test(shared.from) ? "이전 목록으로" : "관제 현황으로")), h("h1", {}, `사건 #${i.id} ${server ? server.name : i.server}`),
      h("p", { cls: "soft" }, `${server ? `${server.role}. ` : "자산 목록에 없는 서버. "}${span(d.begin, d.end)} UTC, 경보 ${sum("alerts")}건, 사본 추정 ${sum("copies")}건`)),
    d.reasons && h("div", { cls: "why-first" }, reasonList(d.reasons)),
    h("div", { cls: "row" }, stateMark(i), h("a", { href: `/soc/incidents/${i.id}/report`, target: "_blank", rel: "noopener" }, done ? "인수인계 보고서" : "보고서 초안"),
      done && h("a", { href: `/soc/incidents/${i.id}/report?download=true` }, "파일로 저장"),
      h("button", { id: "decide", cls: done ? "" : "act", onclick: () => openDecision(done ? "reopen" : null) }, done ? "재조사" : "판단하기"))),
  done && h("div", { cls: "verdict glass" }, h("b", {}, `${shared.overview.labels.decisions[last.kind]} `), last.reason, last.next_steps && `\n다음 할 일: ${last.next_steps}`),
  h("div", { cls: "work" }, timeline(d, done), centre(d, done), questions(d, done)));
  if (focus) $(focus)?.focus({ preventScroll: true });
  if (old === view.number) { const now = boxes(); if (now.length === scrolled.length) now.forEach((box, k) => { box.scrollTop = scrolled[k]; }); }
}

function centre(d, done) {
  const body = { graph: () => [view.holo.root, view.box, legend(["packet", "record", "account", "switch", "joined", "candidate"].filter((k) => view.graph?.edges.some((e) => e.kind === k)))],
    alerts: () => alertsTab(d, done), raw: () => h("div", { cls: "body" }, view.logs.root) }[view.tab]();
  return h("section", { onkeydown: (e) => { if (e.key === "Escape" && view.holo.selected) view.holo.select(null); }, cls: `pane glass held centre ${view.tab}`, "aria-label": "조사 자료" }, h("div", { cls: "scroll", tabindex: "0" },
    h("div", { cls: "tabs", role: "group", "aria-label": "조사 자료" }, Object.entries(TABS).map(([key, text]) => h("button", { type: "button", id: `tab-${key}`, "aria-pressed": String(view.tab === key), onclick: () => { view.tab = key; draw(); } }, text)), view.tab === "graph" && view.holo.controls), body));
}

const RAW = { held: "이 로그의 원문은 있지만 같은 내용의 줄을 찾지 못했습니다.", not_held: "이 로그의 원문이 이 컴퓨터에 없습니다.", not_collected: "공식 자료에 이 로그가 없습니다.", unknown: "원본 로그가 수집되었는지 알 수 없습니다." };
function alertsTab(d, done) {
  const a = view.alert, list = view.list, used = view.draft?.alerts.includes(a?.id), inIncident = a && d.members.some((m) => m.id === a.incident);
  return [
    list && h("p", { cls: "panehead small" }, `${view.filter.rule_text}, ${num(list.total)}건`),
    list && h("div", { cls: "alertlist", tabindex: "0", role: "region", "aria-label": "경보 목록" }, list.items.map((x) => h("button", { id: `alert-${x.id}`, "aria-pressed": String(a?.id === x.id), onclick: () => openAlert(x.id) },
      h("span", {}, full(x.ts)), h("span", { cls: "where soft" }, x.src_ip || "출발지 기록 없음"), h("span", { cls: "soft" }, `행 ${x.line_no}`))),
      list.items.length < list.total && h("button", { id: "alerts-more", onclick: moreAlerts }, `${num(list.total - list.items.length)}건 남음, 더 보기`)),
    a && h("div", { cls: "body" }, h("h3", {}, a.rule_text),
      h("dl", { cls: "fields" }, [["시각", `${iso(a.ts).replace("T", " ").replace("Z", "")} UTC`], ["서버", `${d.assets[a.server]?.name || ""} ${a.server}`],
        ["출발지", a.src_ip ? `${d.assets[a.src_ip]?.name || ""} ${a.src_ip}` : "기록 없음"], ["계정", a.accounts.filter(Boolean).join(" → ") || "기록 없음"],
        ["규칙", `${a.rule_id}, 등급 ${a.level}`], ["로그 파일", a.location], ["경보 위치", `경보 파일 ${a.line_no}행`],
        ["원본 로그", a.source.line ? `${a.source.line.path} ${a.source.line.no}행${a.source.count > 1 ? ` (같은 줄 ${a.source.count}개)` : ""}` : a.full_log ? RAW[a.source.state] : "경보에 로그 원문이 없어 대조할 수 없습니다."]]
        .map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
      h("pre", { tabindex: "0", "aria-label": "로그 원문" }, a.full_log || a.raw),
      !a.full_log && h("p", { cls: "small soft" }, "이 경보에는 로그 원문이 없어 경보 전체를 표시했습니다."),
      h("div", { cls: "row" },
        !done && h("button", { id: "pin", cls: used ? "" : "act", disabled: used || !inIncident, onclick: () => { if (!view.draft) return hold({ alert: a.id, text: `경보 파일 ${a.line_no}행` }); view.draft.alerts.push(a.id); draw(); announce("근거로 추가했습니다."); } }, used ? `${view.open} 근거에 있음` : view.open ? `${view.open} 근거로 추가` : "근거로 추가"),
        a.source.line && h("button", { id: "to-raw", onclick: () => { view.tab = "raw"; draw(); view.logs.set({ server: a.server, log: a.source.line.log, begin: toInput(Math.floor(a.ts) - 300), end: toInput(Math.floor(a.ts) + 300), text: "" }, true); } }, "원본에서 앞뒤 5분 보기")),
      a.copies.length > 0 && h("details", {}, h("summary", {}, `사본으로 추정한 경보 ${a.copies.length}건`), h("ul", { cls: "small" }, a.copies.map((c) => h("li", {}, `${c.line_no}행 ${c.location}, 규칙 ${c.rule_id} ${c.rule_text}, 등급 ${c.level}. ${c.copy_basis}`)))),
      a.full_log && h("details", {}, h("summary", {}, "경보 전체"), h("pre", { tabindex: "0" }, a.raw)))];
}

const firstActivity = () => [...view.detail.activities].sort((a, b) => b.level - a.level || a.first - b.first)[0];

function timeline(d, done) {
  const near = view.more ? d.candidates : [...d.candidates.filter((c) => c.gap <= 0).slice(0, 1), ...d.candidates.filter((c) => c.gap > 0).slice(0, 2)];
  const items = [...d.members.map((m) => ({ ...m, member: true })), ...near].sort((a, b) => a.begin - b.begin || a.id - b.id);
  const rows = [];
  let until = null;
  for (const item of items) {
    if (until !== null && item.begin - until > 60) rows.push(h("li", { cls: `silence ${item.begin - until > 1800 ? "long" : ""}` },
      h("span", {}, `${duration(item.begin - until)} 동안 여기 표시된 사건의 경보 없음`)));
    until = Math.max(until ?? item.end, item.end);
    rows.push(item.member ? member(d, item, done) : candidate(d, item, done));
  }
  const groups = new Map();
  for (const e of d.elsewhere) {
    const g = groups.get(e.incident) || { id: e.incident, server: e.server, n: 0, first: e.first };
    g.n += e.n; g.first = Math.min(g.first, e.first); groups.set(e.incident, g);
  }
  return h("section", { cls: "pane glass held", "aria-labelledby": "t-time" }, h("div", { cls: "scroll", tabindex: "0" }, h("h2", { id: "t-time" }, "타임라인"),
    bars(d.histogram, d.begin, [{ key: "low", cls: "low", text: "등급 0–6" }, { key: "high", cls: "high", text: "등급 7 이상" }]),
    h("ol", {}, rows),
    d.candidates.length > near.length && h("div", { cls: "body" }, h("button", { id: "more", onclick: () => { view.more = true; draw(); } }, `24시간 안의 연결 후보 ${d.candidates.length - near.length}개 더 보기`)),
    d.candidates.length === 0 && h("p", { cls: "empty small" }, "같은 서버에서 24시간 안에 다른 사건이 없습니다. 경보가 없다는 뜻이며 활동이 없다는 뜻은 아닙니다."),
    groups.size > 0 && h("div", { cls: "body" }, h("h3", {}, "같은 출발지가 보인 다른 서버"),
      d.elsewhere.some((e) => d.assets[e.src_ip]?.shared) && h("p", { cls: "shared" }, "공유 주소가 포함되어 있어 같은 사람이라는 근거가 되지 않습니다."),
      h("ul", {}, [...groups.values()].map((g) => h("li", { cls: "candidate" },
        h("a", { href: `#/incident/${g.id}` }, `#${g.id}`), ` ${d.assets[g.server]?.name || g.server}, ${full(g.first)}부터 경보 ${num(g.n)}건`,
        linkTools(d, g.id, done)))))));
}

function member(d, m, done) {
  const own = d.activities.filter((a) => a.incident === m.id);
  return h("li", { cls: "member" },
    h("div", { cls: "row" }, h("b", {}, m.id === d.incident.id ? "이 사건" : `함께 조사 #${m.id}`), h("span", { cls: "soft small" }, `${d.assets[m.server]?.name || m.server}, ${span(m.begin, m.end)}`),
      m.id !== d.incident.id && !done && h("button", { cls: "plain small", id: `undo-${m.id}`, onclick: () => act("links", { other: m.id, verdict: "undone", note: "" }, "연결을 해제했습니다.") }, "연결 해제")),
    own.map((a, k) => h("button", { cls: "activity", id: `act-${m.id}-${k}`, "aria-pressed": String(view.tab === "alerts" && same(view.filter, a)), onclick: () => choose(a) },
      h("span", { cls: "soft" }, time(a.first)), h("span", { cls: "name" }, a.rule_text), h("span", { cls: "nowrap" }, `${num(a.n)}건 `, levelMark(a.level)),
      h("span"), h("span", { cls: "soft small name" }, a.location))));
}
const same = (a, b) => a && a.incident === b.incident && a.rule_id === b.rule_id && a.location === b.location && a.rule_text === b.rule_text;

function candidate(d, c, done) {
  const where = c.gap === 0 ? "시간이 겹침" : `${duration(c.gap)} ${c.gap > 0 ? "뒤" : "전"}`;
  return h("li", { cls: `candidate ${c.unrelated ? "no" : ""}` },
    h("div", {}, h("b", {}, c.unrelated ? "관련 없음으로 판단 " : "연결 후보 "), h("a", { href: `#/incident/${c.id}` }, `#${c.id}`), h("span", { cls: "soft small" }, ` ${full(c.begin)}, ${where}, 경보 ${num(c.alerts)}건`)),
    h("ul", { cls: "rules small" }, c.rules.map((r) => h("li", {}, r.text, h("span", { cls: "soft" }, ` ${num(r.n)}건, 등급 ${r.level}`)))),
    h("ul", { cls: "facts" }, c.facts.map((f) => h("li", {}, `${FACTS[f.kind]} ${d.assets[f.value]?.name || f.value}${f.kind === "source" && d.assets[f.value]?.shared ? " (공유 주소)" : ""}`))),
    linkTools(d, c.id, done, c));
}

function linkTools(d, id, done, c) {
  const verdict = d.links.filter((l) => l.other === id).at(-1);
  const no = verdict?.verdict === "unrelated" && verdict;
  if (done) return no ? h("p", { cls: "small soft" }, no.note) : null;
  if (c && (c.state !== "new" || c.linked)) return h("p", { cls: "small soft" }, "이미 조사 중인 사건입니다. 그 사건을 열어 이 사건을 연결하십시오.");
  if (view.review?.id === id) return h("form", { cls: "reply", onsubmit: (e) => { e.preventDefault(); act("links", { other: id, verdict: "unrelated", note: view.review.note }, "관련 없음으로 기록했습니다.", () => { view.review = null; }); } },
    h("label", { cls: "field" }, h("span", {}, "관련 없다고 판단한 이유"), h("textarea", { id: `why-${id}`, maxlength: 2000, required: true, value: view.review.note, oninput: (e) => { view.review.note = e.target.value; } })),
    h("div", { cls: "row" }, h("button", {}, "관련 없음으로 기록"), h("button", { type: "button", cls: "plain", onclick: () => { view.review = null; draw(); } }, "취소")));
  return h("div", { cls: "row" }, no && h("p", { cls: "small soft" }, `관련 없음: ${no.note}`),
    h("button", { id: `link-${id}`, onclick: () => act("links", { other: id, verdict: "linked", note: "" }, `사건 #${id}을 함께 조사합니다.`) }, "함께 조사"),
    !no && h("button", { cls: "plain", id: `no-${id}`, onclick: () => { view.review = { id, note: "" }; draw(); $(`why-${id}`).focus(); } }, "관련 없음"));
}

async function choose(activity, announceIt = true) {
  const number = view.number;
  if (announceIt) view.tab = "alerts";
  view.filter = activity;
  const query = new URLSearchParams({ rule: activity.rule_id, text: activity.rule_text, location: activity.location, member: activity.incident });
  try {
    const list = await api(`incidents/${number}/alerts?${query}`);
    if (view.number !== number || view.filter !== activity) return;
    view.list = list;
    if (announceIt) announce(`경보 ${list.total}건을 표시했습니다.`);
    if (list.items.length) await openAlert(list.items[0].id); else draw();
  } catch (error) { notice(explain(error)); }
}
async function moreAlerts() {
  const number = view.number, filter = view.filter, list = view.list;
  const query = new URLSearchParams({ rule: filter.rule_id, text: filter.rule_text, location: filter.location, member: filter.incident, offset: list.items.length });
  try {
    const next = await api(`incidents/${number}/alerts?${query}`);
    if (view.list !== list) return;
    list.items.push(...next.items); draw();
  } catch (error) { notice(explain(error)); }
}
async function openAlert(id) {
  const number = view.number;
  view.wanted = id;
  try {
    const alert = await api(`alerts/${id}`);
    if (view.number !== number || view.wanted !== id) return;
    view.alert = alert; draw();
  } catch (error) { notice(explain(error)); }
}

function questions(d, done) {
  const open = Object.fromEntries(d.evaluation.open_items.map((i) => [i.question, i]));
  const L = shared.overview.labels;
  const missing = d.evaluation.blocked.benign;
  return h("section", { cls: "pane glass held", "aria-labelledby": "t-questions" }, h("div", { cls: "scroll", tabindex: "0" }, h("h2", { id: "t-questions" }, "조사 질문", h("span", { cls: "small soft" }, `${num(L.questions.filter((q) => d.answers[q.id]).length)} / ${L.questions.length} 답함`)),
    view.held && !done && h("div", { cls: "held-note", id: "held", tabindex: "-1" }, h("p", {}, h("b", {}, view.held.text), "을 어느 질문의 근거로 붙입니까? 아래에서 질문의 단추를 누르십시오."), h("button", { type: "button", cls: "plain", onclick: () => { view.held = null; draw(); } }, "붙이지 않음")),
    L.questions.map((q) => {
      const a = d.answers[q.id];
      return h("div", { cls: `question ${view.open === q.id ? "answering" : ""}` },
        h("h3", {}, h("span", {}, q.id), q.text, !q.required && h("span", {}, "(선택)")),
        a ? [h("p", { cls: `answer ${a.result}` }, `${L.results[a.result]}, ${L.observations[a.observation]}`), a.note && h("p", { cls: "small" }, a.note),
          h("p", { cls: "small soft" }, [a.alerts.length && `근거 경보 ${a.alerts.map((n) => `${n}행`).join(", ")}`, a.assets.length && `자산 ${a.assets.map((ip) => d.assets[ip]?.name || ip).join(", ")}`,
            a.raw_lines.length && `원본 ${a.raw_lines.map((x) => `${x.log} ${x.no}행`).join(", ")}`, a.source_ref && `원본 로그 ${a.source_ref}`].filter(Boolean).join(" / ")),
          a.observation === "raw_checked" && h("p", { cls: `small ${a.lookups.length ? "verified" : "claimed"}` }, a.lookups.length ? `시스템 조회 기록 ${a.lookups.map((n) => `${n}번`).join(", ")}으로 확인됨` : "분석가의 기록. 시스템이 확인하지 않음")] : h("p", { cls: "soft small" }, "답하지 않음"),
        a && open[q.id] && h("p", { cls: "why" }, open[q.id].why),
        !done && (view.open === q.id ? reply(d, q) : h("button", { id: `edit-${q.id}`, onclick: () => startReply(q, a) }, view.held ? "여기에 붙이기" : a ? "답 바꾸기" : "답하기")));
    }),
    h("div", { cls: "gate" }, done && h("p", { cls: "small soft" }, "아래는 현재 기준으로 다시 본 결과입니다. 기록된 판단은 그때의 기준으로 내려졌고 바뀌지 않습니다."),
      missing.length ? [h("h3", {}, done ? "현재 기준으로 정상 확인에 부족한 것" : "정상 확인에 부족한 것"), h("ul", { cls: "small" }, missing.map((m) => h("li", {}, m)))]
      : h("p", {}, "정상 확인에 필요한 확인이 모두 있습니다. 정상이라는 증명은 아니므로 근거를 다시 보고 판단하십시오."))));
}

function startReply(q, a) {
  view.open = q.id; view.error = "";
  view.draft = { result: a?.result || "unchecked", observation: a?.observation || "unknown", note: a?.note || "", source_ref: a?.source_ref || "",
    from: toInput(a?.checked_from), to: toInput(a?.checked_to), alerts: [...(a?.alerts || [])], assets: [...(a?.assets || [])],
    raw_lines: [...(a?.raw_lines || [])], lookups: [...(a?.lookups || [])] };
  const held = view.held; view.held = null;
  if (held?.line) addLine(held.line); else if (held && !view.draft.alerts.includes(held.alert)) view.draft.alerts.push(held.alert);
  draw(); $(`result-${q.id}`).focus(); $(`result-${q.id}`).closest(".question").scrollIntoView({ block: "nearest" });
}
function reply(d, q) {
  const v = view.draft, L = shared.overview.labels;
  const related = [...new Set([...d.sources.map((s) => s.ip), ...d.members.map((m) => m.server)])].filter((ip) => d.assets[ip]).slice(0, 12);
  const options = (labels, value, skip) => Object.entries(labels).filter(([k]) => k !== skip).map(([k, t]) => h("option", { value: k, selected: k === value }, t));
  const hint = { benign: q.benign_hint, suspicious: q.suspicious_hint, not_found: "찾아봤지만 나오지 않음. 어떻게 찾아봤는지가 중요합니다.", not_applicable: "이 사건에는 맞지 않는 질문", unchecked: "아직 확인하지 않았거나 확인할 수 없었음" };
  return h("form", { cls: "reply", onsubmit: (e) => { e.preventDefault(); saveReply(q.id); } },
    h("label", { cls: "field" }, h("span", {}, "결과"), h("select", { id: `result-${q.id}`, onchange: (e) => { v.result = e.target.value; draw(); } }, options(L.results, v.result, q.may_skip ? "" : "not_applicable")), h("span", {}, hint[v.result])),
    h("label", { cls: "field" }, h("span", {}, "어떻게 확인했는가"), h("select", { id: `obs-${q.id}`, onchange: (e) => { v.observation = e.target.value; draw(); } }, options(L.observations, v.observation))),
    v.observation === "raw_checked" && rawProof(d, v),
    h("label", { cls: "field" }, h("span", {}, "이유와 메모"), h("textarea", { id: "note", maxlength: 2000, value: v.note, oninput: (e) => { v.note = e.target.value; } })),
    h("div", {}, h("p", { cls: "small soft" }, v.alerts.length ? "근거 경보" : "근거 경보가 없습니다. 타임라인에서 경보를 골라 추가하십시오."),
      v.alerts.map((n) => h("div", { cls: "pin" }, h("button", { type: "button", cls: "plain", onclick: () => { view.tab = "alerts"; openAlert(n); } }, `경보 파일 ${n}행`), h("button", { type: "button", cls: "plain", "aria-label": `${n}행 빼기`, onclick: () => { v.alerts = v.alerts.filter((x) => x !== n); draw(); } }, "빼기")))),
    v.raw_lines.length > 0 && h("div", {}, h("p", { cls: "small soft" }, "근거 원본 행"), v.raw_lines.map((x) => h("div", { cls: "pin" }, h("span", {}, `${x.log || x.path} ${x.no}행`),
      h("button", { type: "button", cls: "plain", "aria-label": `${x.no}행 빼기`, onclick: () => { v.raw_lines = v.raw_lines.filter((y) => y !== x); draw(); } }, "빼기")))),
    related.length > 0 && h("fieldset", {}, h("legend", {}, "근거로 쓸 자산 정보"), related.map((ip) => h("label", { cls: "choice small" },
      h("input", { id: `asset-${ip}`, type: "checkbox", checked: v.assets.includes(ip), onchange: (e) => { v.assets = e.target.checked ? [...v.assets, ip] : v.assets.filter((x) => x !== ip); } }),
      `${d.assets[ip].name}, ${d.assets[ip].role}${d.assets[ip].shared ? ", 공유 주소" : ""}`))),
    view.error && h("p", { cls: "error", role: "alert" }, view.error),
    h("div", { cls: "row" }, h("button", { cls: "act", id: "save" }, "답 저장"), h("button", { type: "button", cls: "plain", onclick: () => { view.open = view.draft = null; draw(); $(`edit-${q.id}`)?.focus(); } }, "취소")));
}

// Either lookups this system ran, or the analyst's own statement. Never mixed up.
function rawProof(d, v) {
  const usable = d.lookups.filter((x) => ["found", "none"].includes(x.status) && !x.offset);
  return [h("fieldset", {}, h("legend", {}, "시스템 조회 기록"), usable.length ? usable.slice(-8).map((x) => h("label", { cls: "choice small" },
      h("input", { id: `lookup-${x.id}`, type: "checkbox", checked: v.lookups.includes(x.id), onchange: (e) => { v.lookups = e.target.checked ? [...v.lookups, x.id] : v.lookups.filter((n) => n !== x.id); draw(); } }),
      `${x.id}번 ${serverName(x.server)} ${x.log}, ${span(x.begin, x.end)}${x.text ? `, "${x.text}"` : ""}, ${num(x.total)}줄`)) : h("p", { cls: "small" }, "아직 없습니다. 가운데 원본 로그에서 조회하면 여기에 나옵니다.")),
    !v.lookups.length && [h("p", { cls: "why" }, "조회 기록을 고르지 않으면 분석가의 기록으로만 남고, 시스템이 확인하지 않았다고 표시됩니다."),
      h("label", { cls: "field" }, h("span", {}, "직접 확인한 원본 로그 (서버와 파일)"), h("input", { id: "ref", maxlength: 300, value: v.source_ref, oninput: (e) => { v.source_ref = e.target.value; } })),
      h("fieldset", {}, h("legend", {}, "확인한 시간 범위 (UTC)"), h("div", { cls: "range" },
        h("input", { id: "from", ...TIME, "aria-label": "시작", value: v.from, oninput: (e) => { v.from = e.target.value; } }),
        h("input", { id: "to", ...TIME, "aria-label": "끝", value: v.to, oninput: (e) => { v.to = e.target.value; } })),
        h("p", { cls: "small soft" }, `사건 전체는 ${span(d.begin, d.end)}입니다. Q3과 Q6은 앞뒤 1시간까지 확인해야 합니다.`))]];
}

async function saveReply(question) {
  const v = view.draft, own = v.observation === "raw_checked" && !v.lookups.length;
  await act("answers", { question, result: v.result, observation: v.observation, note: v.note, alerts: v.alerts, assets: v.assets,
    raw_lines: v.raw_lines.map((x) => ({ sha256: x.sha256, no: x.no })), lookups: v.observation === "raw_checked" ? v.lookups : [],
    source_ref: own ? v.source_ref : "", checked_from: own ? fromInput(v.from) : null, checked_to: own ? fromEnd(v.to) : null },
    `${question} 답을 저장했습니다.`, () => { view.open = view.draft = null; }, (text) => { view.error = text; draw(); });
}

async function act(path, body, done, onSaved, onError) {
  const number = view.number;
  if (view.busy) return false;
  view.busy = true;
  try {
    const detail = await api(`incidents/${number}/${path}`, { revision: view.detail.incident.revision, ...body });
    if (view.number !== number) return true;
    notice(""); view.error = ""; view.detail = { reasons: view.detail.reasons, ...detail };
    if (path === "links") refreshGraph();
    onSaved?.(); draw(); announce(done);
    return true;
  } catch (error) {
    if (view.number !== number) return false;
    let text = explain(error);
    if (error.code === "STALE") {
      try { view.detail = await api(`incidents/${number}`); text = "다른 창에서 이 사건이 먼저 바뀌어 최신 내용을 불러왔습니다. 작성하던 내용은 그대로 있으니 확인하고 다시 저장하십시오."; draw(); } catch { /* keep the first message */ }
      if (view.detail.moved_to) { location.hash = `#/incident/${view.detail.moved_to}`; return false; }
    }
    (onError || notice)(text);
    return false;
  } finally { view.busy = false; }
}

// ---- 판단 ----
function openDecision(preset) {
  const form = { kind: preset, reason: "", next: "" };
  const L_ALL = shared.overview.labels, L = L_ALL.decisions;
  const about = { benign: "필수 질문이 모두 확인되었고 정상 근거가 있음", false_positive: "정상 활동인데 규칙이 잘못 울림", handoff: "더 조사할 일을 다음 담당자에게 넘김",
    compromise_suspected: "의심 근거가 있어 대응 담당자에게 넘김", insufficient: "더 확인할 방법이 없어 종결. 정상이라는 뜻이 아님" };
  const dialog = h("dialog", { "aria-labelledby": "dialog-title" });
  const render = (error = "") => {
    const focus = document.activeElement?.id, blocked = view.detail.evaluation.blocked[form.kind] || [], open = view.detail.evaluation.open_items.filter((i) => !i.suspicious);
    const pending = view.detail.candidates.filter((c) => !c.unrelated).length, handing = ["handoff", "compromise_suspected"].includes(form.kind);
    dialog.replaceChildren(h("h2", { id: "dialog-title" }, preset ? "사건을 다시 엽니다" : `사건 #${view.number} 판단`),
      h("form", { onsubmit: async (e) => {
        e.preventDefault();
        if (await act("decisions", { kind: form.kind, reason: form.reason, next_steps: handing ? form.next : "" }, `'${L[form.kind]}' 판단을 기록했습니다.`, () => { view.open = view.draft = null; }, render)) dialog.close();
      } },
        // The answers stay in sight while deciding, instead of being remembered from behind the dialog.
        !preset && h("dl", { cls: "fields recap", "aria-label": "지금까지의 답" }, L_ALL.questions.map((q) => { const a = view.detail.answers[q.id];
          return [h("dt", {}, q.id), h("dd", { cls: a ? `answer ${a.result}` : "" }, h("span", {}, q.text), h("b", {}, a ? `${L_ALL.results[a.result]}, ${L_ALL.observations[a.observation]}` : "답하지 않음"))]; })),
        !preset && h("fieldset", {}, h("legend", {}, "판단"), Object.entries(about).map(([k, t]) => h("label", { cls: "choice" },
          h("input", { type: "radio", name: "kind", id: `kind-${k}`, value: k, checked: form.kind === k, onchange: () => { form.kind = k; render(); } }), h("span", {}, h("b", {}, L[k]), h("span", { cls: "soft small" }, ` ${t}`))))),
        blocked.length > 0 && h("div", { cls: "blocked", role: "status" }, h("b", {}, `지금은 '${L[form.kind]}' 판단을 내릴 수 없습니다.`), h("ul", { cls: "small" }, blocked.map((b) => h("li", {}, b)))),
        form.kind && !preset && !blocked.length && open.length > 0 && h("details", { open: handing }, h("summary", {}, `확인하지 못한 사항 ${open.length}개가 보고서에 들어갑니다`), h("ul", { cls: "small" }, open.map((i) => h("li", {}, `${i.question}: ${i.why}`)))),
        form.kind && !preset && pending > 0 && h("p", { cls: "why" }, `검토하지 않은 연결 후보가 ${pending}개 있습니다. 보고서에 표시됩니다.`),
        h("label", { cls: "field" }, h("span", {}, form.kind === "false_positive" ? "판단 이유. 규칙이 왜 잘못 울렸는지 적으십시오" : preset ? "다시 여는 이유" : "판단 이유"), h("textarea", { id: "reason", maxlength: 2000, required: true, value: form.reason, oninput: (e) => { form.reason = e.target.value; } })),
        handing && h("label", { cls: "field" }, h("span", {}, "다음 담당자가 할 일"), h("textarea", { id: "next", maxlength: 2000, required: true, value: form.next, oninput: (e) => { form.next = e.target.value; } })),
        error && h("p", { cls: "error", role: "alert" }, error),
        h("div", { cls: "row" }, h("button", { cls: "act", id: "confirm", disabled: !form.kind || blocked.length > 0 }, preset ? "재조사 시작" : form.kind ? `'${L[form.kind]}' 기록` : "판단을 고르십시오"), h("button", { type: "button", onclick: () => dialog.close() }, "닫기"))));
    if (focus) $(focus)?.focus();
  };
  dialog.addEventListener("close", () => { dialog.remove(); $("decide")?.focus(); });
  document.body.append(dialog); render(); dialog.showModal();
}
