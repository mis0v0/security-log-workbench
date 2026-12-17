// The overview: one stage with the relation hologram, panels floating above it.
import { h, fill, num, span, full, api, explain, notice, announce, show, shared, query, label, STATES, levelMark, reasonList, serverName } from "./ui.js";
import { Hologram, relationList, legend, KINDS } from "./graph.js";
import { timeline, dayButtons } from "./charts.js";

const CELLS = { held: "원문 있음", part: "원문 일부", not_held: "원문 없음", not_collected: "자료에 없음", unknown: "알 수 없음" };

export async function showOverview(params, current) {
  const [situation, first] = await Promise.all([api("situation"), api("graph")]);
  if (!current()) return;
  document.title = "관제 현황 - 보안관제 작업대";
  const { overview } = shared, side = h("div", { cls: "scroll", "aria-live": "polite" });
  const options = { accounts: false, silent: false, kinds: new Set(["packet", "record", "account", "switch"]) };
  let data = first, range = null, ticket = 0;

  const holo = new Hologram({ label: "경보에 기록된 자산 관계", insets: () => (innerWidth > 1180 ? { left: 30, right: 380, top: 158, bottom: 190 } : {}), onSelect: (s) => (s ? inspect(s) : queuePanel()) });
  const scope = () => range && { begin: range[0], end: range[1] - 0.001 };
  function redraw() {
    const hidden = (n) => (n.kind === "account" && !options.accounts) || (!n.incidents && !options.silent);
    const nodes = data.nodes.filter((n) => !hidden(n)), ids = new Set(nodes.map((n) => n.id));
    holo.setData(nodes, data.edges.filter((e) => ids.has(e.a) && ids.has(e.b) && options.kinds.has(e.kind)));
    rangeText.textContent = range ? `${span(range[0], range[1] - 1)}, 경보 ${num(data.alerts)}건` : `전체 기간, 경보 ${num(data.alerts)}건`;
  }
  async function reload() {
    const mine = ++ticket;
    try {
      const next = await api(`graph?${query(scope() || {})}`);
      if (mine !== ticket || !current()) return;
      data = next; redraw(); announce(`경보 ${data.alerts}건의 관계를 표시했습니다.`);
      holo.selected ? inspect({ type: holo.selected.type, item: holo.find(holo.selected) }) : queuePanel();
    } catch (error) { notice(explain(error)); }
  }

  // ---- 오른쪽 판: 먼저 볼 사건 또는 고른 대상 ----
  async function queuePanel() {
    const mine = ++ticket;
    const list = range ? (await api(`incidents?${query(scope())}`).catch(() => null)) : { items: situation.first, total: null };
    if (!list || mine !== ticket) return;
    fill(side, h("h2", {}, "먼저 볼 사건"),
      h("p", { cls: "small soft" }, range ? `고른 기간의 사건 ${num(list.total)}개 중 이유가 많은 순` : "이유가 많은 순서이며 위험 점수가 아닙니다"),
      h("ol", { cls: "first" }, list.items.slice(0, 6).map((i) => h("li", {}, h("a", { href: `#/incident/${i.id}`,
        onpointerenter: () => hover(i), onpointerleave: () => holo.emphasise(), onfocus: () => hover(i), onblur: () => holo.emphasise() },
        h("span", { cls: "row" }, h("b", {}, `#${i.id}`), h("span", {}, i.server_name || i.server), levelMark(i.max_level, i.copy_max_level)),
        h("span", { cls: "small soft" }, `${full(i.begin)}, 경보 ${num(i.alerts)}건, ${STATES[i.state]}`), reasonList(i.reasons))))),
      !list.items.length && h("p", { cls: "empty" }, "이 기간에 시작하거나 이어진 사건이 없습니다."),
      h("a", { cls: "more", href: `#/queue${range ? `?${query(scope())}` : ""}` }, "대기열에서 모두 보기"));
  }
  const hover = (i) => holo.emphasise({ type: "node", key: holo.nodes.find((n) => n.ips.includes(i.server))?.id });

  async function inspect({ type, item }) {
    const mine = ++ticket, at = new Map(data.nodes.map((n) => [n.id, n]));
    const path = type === "node" ? `graph/node?${query({ key: item.id, ...scope() })}` : `graph/edge?${query({ kind: item.kind, a: item.a, b: item.b, ...scope() })}`;
    const found = await api(path).catch((error) => { notice(explain(error)); return null; });
    if (!found || mine !== ticket) return;
    side.scrollTop = 0; fill(side, panel(type, item, found, at, data, (t) => holo.select(t), () => holo.select(null)));
  }

  // ---- 왼쪽 위: 상태 ----
  const counts = h("ul", { cls: "counts" }, Object.entries(STATES).map(([key, text]) => h("li", {}, h("a", { href: `#/queue?state=${key}` },
    h("b", {}, num(overview.states[key] || 0)), h("span", {}, text)))));
  const rangeText = h("p", { cls: "small soft" });
  const toggle = (text, checked, change) => h("label", { cls: "switch" }, h("input", { type: "checkbox", checked, onchange: (e) => { change(e.target.checked); redraw(); } }), h("i", {}), text);
  const hits = h("span", { cls: "small soft", role: "status" });
  const find = h("label", { cls: "find" }, h("span", { cls: "sr" }, "자산 찾기"), h("input", { type: "search", placeholder: "자산, IP, 계정 찾기", oninput: (e) => { const n = holo.find_text(e.target.value); hits.textContent = n === null ? "" : `${n}곳`; } }), hits);
  const chart = timeline(situation.series, { onRange: (next) => { range = next; reload(); } });
  redraw(); queuePanel();

  show(h("section", { cls: "stage", "aria-label": "관제 현황", onkeydown: (e) => { if (e.key === "Escape" && holo.selected) holo.select(null); } }, holo.root,
    h("div", { cls: "headline" }, h("div", {}, h("h1", {}, "관제 현황"), rangeText), counts),
    h("div", { cls: "glass tools" }, find, toggle("계정", false, (v) => { options.accounts = v; }), toggle("기록 없는 자산", false, (v) => { options.silent = v; }),
      h("fieldset", { cls: "kinds" }, h("legend", { cls: "sr" }, "표시할 관계"), ["packet", "record"].map((k) => h("label", { cls: "switch" }, h("input", { type: "checkbox", checked: true, onchange: (e) => { e.target.checked ? options.kinds.add(k) : options.kinds.delete(k); redraw(); } }), h("i", { cls: `swatch ${k}` }), KINDS[k])))),
    h("aside", { cls: "glass side", "aria-label": "먼저 볼 사건 또는 고른 대상" }, side),
    h("section", { cls: "glass dock", "aria-label": "시간대별 경보" }, h("div", { cls: "row between" }, h("h2", {}, "시간대별 경보"), dayButtons(situation.series, chart)), chart.root,
      h("div", { cls: "row between small soft" }, h("span", { cls: "row" }, h("span", { cls: "key low" }, "등급 0–6"), h("span", { cls: "key high" }, "등급 7 이상"), "제곱근 눈금, 끌어서 기간 선택"), chart.readout))),
    h("div", { cls: "lower" }, reasonsPanel(situation.reasons), coveragePanel(situation.coverage)),
    h("p", { cls: "small soft foot" }, `원본 경보 ${num(overview.raw)}건 가운데 중복 수집으로 추정한 ${num(overview.copies)}건을 빼고 ${num(overview.analyzed)}건을 셉니다. 선은 경보에 함께 기록되었다는 뜻이며, 실제 배선이나 공격 경로가 아닙니다. 시각은 모두 UTC입니다.`));
}

// Shared with the incident page.
export function panel(type, item, found, at, graph, onPick, onClose, incident = null) {
  const close = h("button", { type: "button", cls: "plain", onclick: onClose }, "닫기");
  const a = at.get(item.a), b = at.get(item.b);
  const direction = type === "edge" && item.kind === "packet" ? `${a.label}에서 나온 패킷 ${num(found.a_to_b)}건, ${b.label}에서 나온 패킷 ${num(found.b_to_a)}건. 패킷 방향이며 누가 연결을 시작했는지는 알 수 없습니다.`
    : type === "edge" && item.kind === "record" ? `${num(found.a_to_b ? found.a_to_b : found.b_to_a)}건에서 ${(found.a_to_b ? a : b).label}이 ${(found.a_to_b ? b : a).label}의 로그에 출발지로 기록되었습니다.` : null;
  return [
    h("div", { cls: "row between" }, h("h2", {}, type === "node" ? item.label : `${a.label} · ${b.label}`), close),
    type === "node" ? h("p", { cls: "small soft" }, [item.role, item.ips.join(", "), item.members && `주소 ${num(item.members)}개`].filter(Boolean).join(", ")) : h("p", { cls: "small" }, h("i", { cls: `swatch ${item.kind}` }), label("relations", item.kind)),
    item.shared && h("p", { cls: "why" }, "여러 사용자가 공유하는 주소입니다. 이 주소만으로 사람을 특정할 수 없습니다."),
    type === "node" && !item.listed && item.kind === "unknown" && h("p", { cls: "why" }, "자산 목록에 없는 내부 대역 주소입니다."),
    direction && h("p", { cls: "small" }, direction),
    type === "node" && h("p", { cls: "small soft" }, `이 자산과 관련된 경보 ${num(found.total)}건`),
    h("h3", {}, `근거가 된 탐지 ${num(found.kinds)}종`),
    h("ul", { cls: "detections" }, found.detections.map((d) => h("li", {}, levelMark(d.level), h("div", {}, h("span", {}, d.rule_text), h("span", { cls: "small soft" }, `${serverName(d.server)} ${d.location.replace("/var/log/", "")}, ${full(d.first)}`)), h("b", {}, num(d.n))))),
    found.kinds > found.detections.length && h("p", { cls: "small soft" }, `등급이 높은 ${found.detections.length}종만 표시`),
    type === "node" && [h("h3", {}, "기록된 관계"), relationList(graph, item.id, onPick)],
    incident === null && [h("h3", {}, `관련 사건 ${num(found.incident_count)}개`),
      h("ul", { cls: "chips" }, found.incidents.map((i) => h("li", {}, h("a", { href: `#/incident/${i.id}` }, `#${i.id}`, h("span", {}, ` ${num(i.n)}건`)))))],
    type === "node" && item.ips.length > 0 && incident === null && h("div", { cls: "row" }, h("a", { cls: "more", href: `#/queue?${query({ q: item.ips[0] })}` }, "대기열에서 보기"),
      shared.overview.servers.some((s) => item.ips.includes(s.ip)) && h("a", { cls: "more", href: `#/logs?${query({ server: item.ips.find((ip) => shared.overview.servers.some((s) => s.ip === ip)) })}` }, "원본 로그 보기")),
  ].flat(2).filter(Boolean);
}

function reasonsPanel(counts) {
  return h("section", { cls: "glass pad" }, h("h2", {}, "먼저 볼 이유별 사건"), h("p", { cls: "small soft" }, "한 사건에 이유가 여러 개일 수 있습니다."),
    h("ul", { cls: "why-counts" }, Object.entries(shared.overview.labels.reasons).map(([key, text]) => h("li", {}, h("a", { href: `#/queue?reason=${key}` }, h("b", {}, num(counts[key])), h("span", {}, text))))));
}

function coveragePanel(coverage) {
  return h("section", { cls: "glass pad cover" }, h("h2", {}, "서버별 관측 상태"),
    h("p", { cls: "small soft" }, "숫자는 경보 수입니다. 경보가 0이어도 활동이 없었다는 뜻은 아닙니다."),
    h("div", { cls: "tablewrap", tabindex: 0, role: "region", "aria-label": "서버별 관측 상태 표" }, h("table", { cls: "matrix" },
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "서버"), coverage.groups.map((g) => h("th", { scope: "col" }, g.text)))),
      h("tbody", {}, coverage.rows.map((r) => h("tr", {}, h("th", { scope: "row" }, r.name), coverage.groups.map((g) => {
        const c = r.cells[g.key], text = `${r.name} ${g.text}: 경보 ${num(c.alerts)}건, ${CELLS[c.state]}${c.lines ? ` ${num(c.lines)}줄` : ""}`;
        const body = [h("b", {}, c.alerts || c.state !== "not_collected" ? num(c.alerts) : "–"), " ", h("span", { cls: `mark ${c.state}` }, CELLS[c.state])];
        return h("td", { title: text }, ["held", "part"].includes(c.state) ? h("a", { href: `#/logs?${query({ server: r.server, log: c.log })}` }, body, h("span", { cls: "sr" }, `, ${r.name} ${g.text} 원본 로그 열기`)) : h("div", {}, body));
      })))))));
}
export { legend };
