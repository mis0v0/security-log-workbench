// Alert text is untrusted. Nothing here parses HTML: h() only creates text nodes.
const $ = (id) => document.getElementById(id);
const main = $("main");
let overview, view = {}, loadId = 0;

function h(tag, props = {}, ...children) {
  const svg = ["svg", "rect", "line", "path", "title", "circle"].includes(tag);
  const node = svg ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (["value", "checked", "disabled", "open"].includes(key)) node[key] = value;
    else node.setAttribute(key === "cls" ? "class" : key, value === true ? "" : value);
  }
  node.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

const show = (...nodes) => main.replaceChildren(...nodes.filter(Boolean));
const num = (n) => Number(n).toLocaleString("ko-KR");
const iso = (ts) => new Date(ts * 1000).toISOString();
const day = (ts) => iso(ts).slice(5, 10);
const time = (ts) => iso(ts).slice(11, 19);
const full = (ts) => `${day(ts)} ${time(ts)}`;
const span = (a, b) => `${full(a)} – ${day(a) === day(b) ? time(b) : full(b)}`;
function duration(seconds) {
  const s = Math.round(Math.abs(seconds));
  if (s < 60) return `${s}초`;
  if (s < 3600) return `${Math.floor(s / 60)}분 ${s % 60}초`;
  return `${Math.floor(s / 3600)}시간 ${Math.round((s % 3600) / 60)}분`;
}
const STATES = { new: "새 사건", investigating: "조사 중", handed_off: "이관됨", closed: "종결" };
const FACTS = { server: "같은 서버", source: "같은 출발지", account: "같은 계정" };

async function api(path, body) {
  let response;
  try {
    response = await fetch(`/api/soc/${path}`, body && {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw { message: "작업대 서버에 연결할 수 없습니다. 터미널에서 실행 중인지 확인하십시오.", reasons: [] };
  }
  const data = await response.json().catch(() => ({ message: "서버가 응답을 만들지 못했습니다.", reasons: [] }));
  if (!response.ok) throw { reasons: [], ...data };
  return data;
}
const explain = (error) => [error.message || String(error), ...(error.reasons || [])].join("\n");
function notice(text) { $("notice").textContent = text || ""; $("notice").hidden = !text; }
const announce = (text) => { $("live").textContent = text; };

function levelMark(level, copyLevel) {
  const kind = level >= 10 ? "top-level" : level >= 7 ? "mid" : "";
  const shape = level >= 10 ? "M6.5 1 12 6.5 6.5 12 1 6.5Z" : level >= 7 ? "M6.5 1.5 12 11.5H1Z" : "M2 6.5H11";
  return h("span", { cls: `level ${kind}` }, h("svg", { viewBox: "0 0 13 13", "aria-hidden": "true" }, h("path", { d: shape })),
    h("span", {}, h("span", { cls: "sr" }, "등급 "), String(level)),
    copyLevel > level && h("span", { cls: "small soft", title: "사본으로 추정한 경보에 붙은 등급이 더 높습니다" }, `사본 ${copyLevel}`));
}
const stateMark = (item) => h("span", { cls: `state ${item.state}` }, STATES[item.state]);

// ---- 대기열 ----
function queueHash(query, changes) {
  const next = new URLSearchParams(query);
  for (const [k, v] of Object.entries({ offset: "", ...changes })) v ? next.set(k, v) : next.delete(k);
  return `#/${next.size ? `?${next}` : ""}`;
}

async function showQueue(query) {
  const id = ++loadId;
  const [fresh, data] = await Promise.all([api("overview"), api(`incidents?${query}`)]);
  if (id !== loadId) return;
  overview = fresh; view = {}; drawSource();
  document.title = "대기열 - 보안관제 작업대";
  const state = query.get("state") || "", offset = Number(query.get("offset") || 0);
  const total = Object.values(overview.states).reduce((a, b) => a + b, 0);
  const pick = (name, label, options) => h("label", { cls: "row" }, label, h("select", {
    id: `pick-${name}`, onchange: (e) => { location.hash = queueHash(query, { [name]: e.target.value }); } },
    options.map(([value, text]) => h("option", { value, selected: (query.get(name) || options[0][0]) === value }, text))));
  show(
    h("h1", {}, "사건 대기열"),
    h("p", { cls: "soft" }, `원본 경보 ${num(overview.raw)}건에서 중복 수집으로 추정한 ${num(overview.copies)}건을 표시하고, 나머지 ${num(overview.analyzed)}건을 같은 서버와 ${overview.source.gap_seconds / 60}분 간격으로 묶었습니다.`),
    h("nav", { cls: "counts", "aria-label": "상태별 사건" }, [["", "전체", total], ...Object.entries(STATES).map(([k, v]) => [k, v, overview.states[k] || 0])]
      .map(([key, label, count]) => h("a", { href: queueHash(query, { state: key }), "aria-current": key === state ? "true" : null }, label, h("b", {}, num(count))))),
    h("div", { cls: "row" },
      pick("server", "서버", [["", "모든 서버"], ...overview.servers.map((s) => [s.ip, s.name ? `${s.name} (${s.role})` : s.ip])]),
      pick("sort", "정렬", [["level", "등급 높은 순"], ["time", "오래된 순"], ["recent", "최근 순"], ["alerts", "경보 많은 순"]]),
      h("span", { cls: "soft small" }, "등급은 탐지 규칙이 붙인 값이며 조사 우선순위가 아닙니다. 시각은 모두 UTC입니다.")),
    h("div", { cls: "tablewrap", tabindex: "0", role: "region", "aria-label": "사건 목록" }, data.items.length ? h("table", {},
      h("thead", {}, h("tr", {}, ["사건", "최고 등급", "서버", "시간", "주요 탐지"].map((t) => h("th", { scope: "col" }, t)),
        h("th", { scope: "col", cls: "num" }, "경보"), h("th", { scope: "col", cls: "num" }, "사본"), h("th", { scope: "col" }, "상태"))),
      h("tbody", {}, data.items.map((i) => h("tr", {},
        h("td", {}, h("a", { cls: "go", href: `#/incident/${i.id}` }, `#${i.id}`)),
        h("td", {}, levelMark(i.max_level, i.copy_max_level)),
        h("td", {}, h("div", {}, i.server_name || i.server), h("div", { cls: "soft small" }, i.server_role || "자산 목록에 없음")),
        h("td", { cls: "nowrap" }, span(i.begin, i.end), h("div", { cls: "soft small" }, duration(i.end - i.begin))),
        h("td", {}, h("ul", { cls: "rules small" }, i.rules.map((r) => h("li", {}, `${r.text} `, h("span", { cls: "soft" }, `${num(r.n)}건`))))),
        h("td", { cls: "num" }, num(i.alerts)), h("td", { cls: "num soft" }, num(i.copies)),
        h("td", {}, stateMark(i), h("div", { cls: "soft small" }, [i.decision && overview.labels.decisions[i.decision], i.linked && `연결 ${i.linked}개`].filter(Boolean).join(", ")))))))
      : h("p", { cls: "empty" }, "조건에 맞는 사건이 없습니다. 서버나 상태 조건을 바꿔 보십시오.")),
    h("div", { cls: "row small" }, h("p", { cls: "soft" }, data.total ? `${num(data.total)}개 중 ${num(offset + 1)}–${num(offset + data.items.length)}` : ""),
      offset > 0 && h("a", { href: queueHash(query, { offset: String(Math.max(offset - 50, 0) || "") }) }, "이전 50개"),
      offset + data.items.length < data.total && h("a", { href: queueHash(query, { offset: String(offset + 50) }) }, "다음 50개")));
}

function drawSource() {
  $("source").textContent = `${overview.source.name}, 파일 재생`;
  location.hash.startsWith("#/incident/") ? $("nav-queue").removeAttribute("aria-current") : $("nav-queue").setAttribute("aria-current", "page");
}

// ---- 사건 ----
async function showIncident(number) {
  const id = ++loadId;
  const [fresh, detail] = await Promise.all([api("overview"), api(`incidents/${number}`)]);
  if (id !== loadId) return;
  overview = fresh;
  if (detail.moved_to) { location.replace(`#/incident/${detail.moved_to}`); return; }
  const keep = view.number === number ? view : {};
  view = { number, filter: null, list: null, alert: null, open: null, draft: null, more: false, review: null, error: "", ...keep, detail };
  drawSource();
  document.title = `사건 #${number} - 보안관제 작업대`;
  draw();
  if (!view.list) await choose(firstActivity(), false);
}
const firstActivity = () => [...view.detail.activities].sort((a, b) => b.level - a.level || a.first - b.first)[0];

function draw() {
  const focus = document.activeElement?.id, boxes = () => [...document.querySelectorAll(".alertlist, .held")];
  const scrolled = boxes().map((box) => box.scrollTop), old = view.drawn;
  view.drawn = view.number;
  const d = view.detail, i = d.incident, done = ["closed", "handed_off"].includes(i.state);
  const last = d.decisions.at(-1), server = d.assets[i.server];
  show(
    h("div", { cls: "head" },
      h("div", {}, h("p", { cls: "small" }, h("a", { href: "#/" }, "대기열로")),
        h("h1", {}, `사건 #${i.id} ${server ? `${server.role} ${server.name}` : i.server}`),
        h("p", { cls: "soft" }, `${span(d.begin, d.end)} UTC, 경보 ${num(d.members.reduce((s, m) => s + m.alerts, 0))}건, 사본 추정 ${num(d.members.reduce((s, m) => s + m.copies, 0))}건`)),
      stateMark(i),
      h("a", { href: `/soc/incidents/${i.id}/report`, target: "_blank", rel: "noopener" }, done ? "인수인계 보고서" : "보고서 초안"),
      done && h("a", { href: `/soc/incidents/${i.id}/report?download=true` }, "파일로 저장"),
      h("button", { id: "decide", cls: done ? "" : "act", onclick: () => openDecision(done ? "reopen" : null) }, done ? "재조사" : "판단하기")),
    done && h("div", { cls: "verdict" }, h("b", {}, `${overview.labels.decisions[last.kind]} `), last.reason, last.next_steps && `\n다음 할 일: ${last.next_steps}`),
    relation(d),
    h("div", { cls: "work" }, timeline(d, done), evidence(d, done), questions(d, done)));
  if (focus) $(focus)?.focus({ preventScroll: true });
  if (old === view.number) { const now = boxes(); if (now.length === scrolled.length) now.forEach((box, k) => { box.scrollTop = scrolled[k]; }); }
}

function device(ip, note, source) {
  const a = view.detail.assets[ip];
  if (!ip) return h("div", { cls: "device unknown" }, h("b", {}, "출발지 기록 없음"), h("span", { cls: "soft small" }, note));
  return h("div", { cls: `device ${a ? "" : "unknown"}` }, h("b", {}, a ? a.name : ip),
    h("span", { cls: "soft small" }, [a ? `${a.role}, ${ip}` : "자산 목록에 없음", note && h("br"), note]),
    source && a?.shared && h("div", { cls: "shared" }, "여러 사용자가 공유하는 주소"));
}
const arrow = (text, possible) => h("div", { cls: `flow ${possible ? "possible" : ""}` }, text,
  h("svg", { viewBox: "0 0 92 12", "aria-hidden": "true" }, h("path", { d: "M0 6H88M82 1l7 5-7 5" })));

function relation(d) {
  const shown = d.sources.slice(0, 3), servers = [...new Set(d.members.map((m) => m.server))];
  const others = [...new Set(d.elsewhere.map((e) => e.server))];
  return h("section", { cls: "relation", "aria-label": "사건에 나온 장비" },
    h("div", { cls: "stack" }, shown.map((s) => device(s.ip, `경보 ${num(s.n)}건`, true)),
      d.sources.length > 3 && h("p", { cls: "soft small" }, `외 출발지 ${d.sources.length - 3}곳`)),
    arrow("경보에 기록"),
    h("div", { cls: "stack" }, servers.map((ip) => device(ip))),
    others.length > 0 && [arrow("같은 출발지, 전후 1시간", true),
      h("ul", { cls: "device" }, others.map((ip) => h("li", {}, d.assets[ip]?.name || ip,
        h("span", { cls: "soft small" }, ` 경보 ${num(d.elsewhere.filter((e) => e.server === ip).reduce((n, e) => n + e.n, 0))}건`))))]);
}

function chart(d) {
  const bins = d.histogram, totals = bins.low.map((v, k) => v + bins.high[k]), peak = Math.max(...totals);
  // Square root keeps single alerts visible beside bursts; the caption says so.
  const size = (v) => (v ? Math.max(Math.sqrt(v / peak) * 66, 3) : 0);
  return h("figure", { cls: "chart" },
    h("figcaption", {}, h("span", { cls: "key" }, "등급 0–6"), h("span", { cls: "key hi" }, "등급 7 이상"), h("span", {}, `막대 하나 ${duration(bins.width)}, 최대 ${num(peak)}건, 높이는 제곱근 눈금`)),
    h("svg", { viewBox: "0 0 720 74", preserveAspectRatio: "none", role: "img", "aria-label": "사건 시간대별 경보 수. 같은 내용이 아래 활동 목록에 있습니다." },
      h("line", { cls: "axis", x1: 0, x2: 720, y1: 73, y2: 73 }),
      totals.map((t, k) => {
        if (!t) return null;
        const height = size(t), high = bins.high[k] ? Math.max(height * bins.high[k] / t, 3) : 0;
        return [h("rect", { cls: "low", x: k * 10 + 1, width: 8, y: 72 - height, height: Math.max(height - high, 0) }),
          h("rect", { cls: "high", x: k * 10 + 1, width: 8, y: 72 - high, height: high }),
          h("rect", { x: k * 10, width: 10, y: 0, height: 74, fill: "transparent" },
            h("title", {}, `${full(d.begin + k * bins.width)}부터 ${num(t)}건 (등급 7 이상 ${num(bins.high[k])}건)`))];
      })),
    h("div", { cls: "ends" }, h("span", {}, full(d.begin)), h("span", {}, full(d.end))));
}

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
  return h("section", { cls: "pane", "aria-labelledby": "t-time" }, h("h2", { id: "t-time" }, "타임라인"), chart(d),
    h("ol", {}, rows),
    d.candidates.length > near.length && h("div", { cls: "body" }, h("button", { id: "more", onclick: () => { view.more = true; draw(); } }, `24시간 안의 연결 후보 ${d.candidates.length - near.length}개 더 보기`)),
    d.candidates.length === 0 && h("p", { cls: "empty small" }, "같은 서버에서 24시간 안에 다른 사건이 없습니다. 경보가 없다는 뜻이며 활동이 없다는 뜻은 아닙니다."),
    groups.size > 0 && h("div", { cls: "body" }, h("h3", {}, "같은 출발지가 보인 다른 서버"),
      d.elsewhere.some((e) => d.assets[e.src_ip]?.shared) && h("p", { cls: "shared" }, "공유 주소가 포함되어 있어 같은 사람이라는 근거가 되지 않습니다."),
      h("ul", {}, [...groups.values()].map((g) => h("li", { cls: "candidate" },
        h("a", { href: `#/incident/${g.id}` }, `#${g.id}`), ` ${d.assets[g.server]?.name || g.server}, ${full(g.first)}부터 경보 ${num(g.n)}건`,
        linkTools(d, g.id, done))))));
}

function member(d, m, done) {
  const own = d.activities.filter((a) => a.incident === m.id);
  return h("li", { cls: "member" },
    h("div", { cls: "row" }, h("b", {}, m.id === d.incident.id ? "이 사건" : `함께 조사 #${m.id}`), h("span", { cls: "soft small" }, `${d.assets[m.server]?.name || m.server}, ${span(m.begin, m.end)}`),
      m.id !== d.incident.id && !done && h("button", { cls: "plain small", id: `undo-${m.id}`, onclick: () => act("links", { other: m.id, verdict: "undone", note: "" }, "연결을 해제했습니다.") }, "연결 해제")),
    own.map((a, k) => h("button", { cls: "activity", id: `act-${m.id}-${k}`, "aria-pressed": String(view.filter === a || same(view.filter, a)), onclick: () => choose(a) },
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

function evidence(d, done) {
  const a = view.alert, list = view.list, used = view.draft?.alerts.includes(a?.id);
  const inIncident = a && d.members.some((m) => m.id === a.incident);
  return h("section", { cls: "pane held", tabindex: "0", "aria-labelledby": "t-evidence" }, h("h2", { id: "t-evidence" }, "근거"),
    list && h("p", { cls: "panehead small" }, `${view.filter.rule_text}, ${num(list.total)}건`),
    list && h("div", { cls: "alertlist", tabindex: "0", role: "region", "aria-label": "경보 목록" }, list.items.map((x) => h("button", { id: `alert-${x.id}`, "aria-pressed": String(a?.id === x.id), onclick: () => openAlert(x.id) },
      h("span", {}, full(x.ts)), h("span", { cls: "where soft" }, x.src_ip || "출발지 기록 없음"), h("span", { cls: "soft" }, `행 ${x.line_no}`))),
      list.items.length < list.total && h("button", { id: "alerts-more", onclick: moreAlerts }, `${num(list.total - list.items.length)}건 남음, 더 보기`)),
    a && h("div", { cls: "body" }, h("h3", {}, a.rule_text),
      h("dl", { cls: "fields" }, [["시각", `${iso(a.ts).replace("T", " ").replace("Z", "")} UTC`], ["서버", `${d.assets[a.server]?.name || ""} ${a.server}`],
        ["출발지", a.src_ip ? `${d.assets[a.src_ip]?.name || ""} ${a.src_ip}` : "기록 없음"],
        ["계정", [a.src_account, a.dst_account].filter(Boolean).join(" → ") || "기록 없음"],
        ["규칙", `${a.rule_id}, 등급 ${a.level}`], ["로그 파일", a.location], ["원본 위치", `경보 파일 ${a.line_no}행`]]
        .map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
      h("pre", { tabindex: "0", "aria-label": "로그 원문" }, a.full_log || a.raw),
      !a.full_log && h("p", { cls: "small soft" }, "이 경보에는 로그 원문이 없어 경보 전체를 표시했습니다."),
      !done && (view.open ? h("button", { id: "pin", cls: used ? "" : "act", disabled: used || !inIncident, onclick: () => { view.draft.alerts.push(a.id); draw(); announce("근거로 추가했습니다."); } }, used ? `${view.open} 근거에 있음` : `${view.open} 근거로 추가`)
        : h("p", { cls: "small soft" }, "오른쪽에서 질문의 답을 열면 이 경보를 근거로 추가할 수 있습니다.")),
      a.copies.length > 0 && h("details", {}, h("summary", {}, `사본으로 추정한 경보 ${a.copies.length}건`), h("ul", { cls: "small" }, a.copies.map((c) => h("li", {}, `${c.line_no}행 ${c.location}, 규칙 ${c.rule_id} ${c.rule_text}, 등급 ${c.level}. ${c.copy_basis}`)))),
      a.full_log && h("details", {}, h("summary", {}, "경보 전체"), h("pre", { tabindex: "0" }, a.raw))),
    h("details", { cls: "body" }, h("summary", {}, "경보가 나온 로그 파일"),
      h("p", { cls: "small soft" }, "여기에 없는 로그는 경보가 없었는지, 수집되지 않았는지 이 자료만으로 알 수 없습니다."),
      h("ul", { cls: "small" }, d.files.map((f) => h("li", {}, `${d.assets[f.server]?.name || f.server} ${f.location}, ${num(f.n)}건, ${span(f.first, f.last)}`)))));
}

function questions(d, done) {
  const open = Object.fromEntries(d.evaluation.open_items.map((i) => [i.question, i]));
  const L = overview.labels;
  const missing = d.evaluation.blocked.benign;
  return h("section", { cls: "pane held", tabindex: "0", "aria-labelledby": "t-questions" }, h("h2", { id: "t-questions" }, "조사 질문"),
    L.questions.map((q) => {
      const a = d.answers[q.id];
      return h("div", { cls: "question" },
        h("h3", {}, h("span", {}, q.id), q.text, !q.required && h("span", {}, "(선택)")),
        a ? [h("p", { cls: `answer ${a.result}` }, `${L.results[a.result]}, ${L.observations[a.observation]}`), a.note && h("p", { cls: "small" }, a.note),
          h("p", { cls: "small soft" }, [a.alerts.length && `근거 경보 ${a.alerts.map((n) => `${n}행`).join(", ")}`, a.assets.length && `자산 ${a.assets.map((ip) => d.assets[ip]?.name || ip).join(", ")}`,
            a.source_ref && `원본 로그 ${a.source_ref}`].filter(Boolean).join(" / "))] : h("p", { cls: "soft small" }, "아직 답하지 않았습니다."),
        a && open[q.id] && h("p", { cls: "why" }, open[q.id].why),
        !done && (view.open === q.id ? reply(d, q) : h("button", { id: `edit-${q.id}`, onclick: () => startReply(q, a) }, a ? "답 바꾸기" : "답하기")));
    }),
    h("div", { cls: "gate" }, missing.length ? [h("h3", {}, "정상 확인에 부족한 것"), h("ul", { cls: "small" }, missing.map((m) => h("li", {}, m)))]
      : h("p", {}, "정상 확인에 필요한 확인이 모두 있습니다. 정상이라는 증명은 아니므로 근거를 다시 보고 판단하십시오.")));
}

const toInput = (ts) => (ts === null || ts === undefined ? "" : iso(ts).slice(0, 19));
const fromInput = (text) => { const t = Date.parse(`${text}Z`); return text && !Number.isNaN(t) ? t / 1000 : null; };
function startReply(q, a) {
  view.open = q.id; view.error = "";
  view.draft = { result: a?.result || "unchecked", observation: a?.observation || "unknown", note: a?.note || "", source_ref: a?.source_ref || "",
    from: toInput(a?.checked_from), to: toInput(a?.checked_to), alerts: [...(a?.alerts || [])], assets: [...(a?.assets || [])] };
  draw(); $(`result-${q.id}`).focus(); $(`result-${q.id}`).closest(".question").scrollIntoView({ block: "nearest" });
}
function reply(d, q) {
  const v = view.draft, L = overview.labels;
  const related = [...new Set([...d.sources.map((s) => s.ip), ...d.members.map((m) => m.server)])].filter((ip) => d.assets[ip]).slice(0, 12);
  const options = (labels, value, skip) => Object.entries(labels).filter(([k]) => k !== skip).map(([k, t]) => h("option", { value: k, selected: k === value }, t));
  const hint = { benign: q.benign_hint, suspicious: q.suspicious_hint, not_found: "찾아봤지만 나오지 않음. 어떻게 찾아봤는지가 중요합니다.", not_applicable: "이 사건에는 맞지 않는 질문", unchecked: "아직 확인하지 않았거나 확인할 수 없었음" };
  return h("form", { cls: "reply", onsubmit: (e) => { e.preventDefault(); saveReply(q.id); } },
    h("label", { cls: "field" }, h("span", {}, "결과"), h("select", { id: `result-${q.id}`, onchange: (e) => { v.result = e.target.value; draw(); } }, options(L.results, v.result, q.may_skip ? "" : "not_applicable")), h("span", {}, hint[v.result])),
    h("label", { cls: "field" }, h("span", {}, "어떻게 확인했는가"), h("select", { id: `obs-${q.id}`, onchange: (e) => { v.observation = e.target.value; draw(); } }, options(L.observations, v.observation))),
    v.observation === "raw_checked" && [
      h("label", { cls: "field" }, h("span", {}, "확인한 원본 로그 (서버와 파일)"), h("input", { id: "ref", maxlength: 300, value: v.source_ref, oninput: (e) => { v.source_ref = e.target.value; } })),
      h("fieldset", {}, h("legend", {}, "확인한 시간 범위 (UTC)"), h("div", { cls: "range" },
        h("input", { id: "from", type: "datetime-local", step: 1, "aria-label": "시작", value: v.from, oninput: (e) => { v.from = e.target.value; } }),
        h("input", { id: "to", type: "datetime-local", step: 1, "aria-label": "끝", value: v.to, oninput: (e) => { v.to = e.target.value; } })),
        h("p", { cls: "small soft" }, `사건 전체는 ${span(d.begin, d.end)}입니다. 실제로 확인한 범위만 적으십시오.`))],
    h("label", { cls: "field" }, h("span", {}, "이유와 메모"), h("textarea", { id: "note", maxlength: 2000, value: v.note, oninput: (e) => { v.note = e.target.value; } })),
    h("div", {}, h("p", { cls: "small soft" }, v.alerts.length ? "근거 경보" : "근거 경보가 없습니다. 왼쪽 근거에서 경보를 골라 추가하십시오."),
      v.alerts.map((n) => h("div", { cls: "pin" }, h("button", { type: "button", cls: "plain", onclick: () => openAlert(n) }, `경보 파일 ${n}행`), h("button", { type: "button", cls: "plain", "aria-label": `${n}행 빼기`, onclick: () => { v.alerts = v.alerts.filter((x) => x !== n); draw(); } }, "빼기")))),
    related.length > 0 && h("fieldset", {}, h("legend", {}, "근거로 쓸 자산 정보"), related.map((ip) => h("label", { cls: "choice small" },
      h("input", { id: `asset-${ip}`, type: "checkbox", checked: v.assets.includes(ip), onchange: (e) => { v.assets = e.target.checked ? [...v.assets, ip] : v.assets.filter((x) => x !== ip); } }),
      `${d.assets[ip].name}, ${d.assets[ip].role}${d.assets[ip].shared ? ", 공유 주소" : ""}`))),
    view.error && h("p", { cls: "error", role: "alert" }, view.error),
    h("div", { cls: "row" }, h("button", { cls: "act", id: "save" }, "답 저장"), h("button", { type: "button", cls: "plain", onclick: () => { view.open = view.draft = null; draw(); $(`edit-${q.id}`)?.focus(); } }, "취소")));
}

async function saveReply(question) {
  const v = view.draft, raw = v.observation === "raw_checked";
  // The end box has whole seconds; include the second it names.
  const to = raw ? fromInput(v.to) : null;
  await act("answers", { question, result: v.result, observation: v.observation, note: v.note, alerts: v.alerts, assets: v.assets,
    source_ref: raw ? v.source_ref : "", checked_from: raw ? fromInput(v.from) : null, checked_to: to === null || to % 1 ? to : to + 0.999 },
    `${question} 답을 저장했습니다.`, () => { view.open = view.draft = null; }, (text) => { view.error = text; draw(); });
}

async function act(path, body, done, onSaved, onError) {
  const number = view.number;
  if (view.busy) return false;
  view.busy = true;
  try {
    const detail = await api(`incidents/${number}/${path}`, { revision: view.detail.incident.revision, ...body });
    if (view.number !== number) return true;
    notice(""); view.error = ""; view.detail = detail;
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
  const L = overview.labels.decisions;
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

// ---- 이동 ----
async function route() {
  notice("");
  document.querySelectorAll("dialog").forEach((d) => d.close());
  const match = /^#\/incident\/(\d+)$/.exec(location.hash);
  if (view.draft && view.number !== Number(match?.[1]) && !confirm("저장하지 않은 답이 있습니다. 버리고 이동할까요?")) {
    history.replaceState(null, "", `#/incident/${view.number}`);
    return;
  }
  const entering = match && view.number !== Number(match[1]);
  try {
    if (match) await showIncident(Number(match[1]));
    else await showQueue(new URLSearchParams(location.hash.split("?")[1] || ""));
    if (entering) scrollTo(0, 0);
  } catch (error) {
    notice(explain(error));
    main.replaceChildren(h("p", { cls: "empty" }, h("a", { href: "#/" }, "대기열로 돌아가기")));
  }
}
addEventListener("hashchange", route);
document.querySelector(".skip").addEventListener("click", (e) => { e.preventDefault(); main.focus(); });
addEventListener("beforeunload", (e) => { if (view.draft) e.preventDefault(); });
route();
