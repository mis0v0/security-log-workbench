import { $, h, fill, num, full, span, duration, toInput, fromInput, fromEnd, TIME, api, show, shared, query, STATES, levelMark, stateMark, reasonList } from "./ui.js";
import { spark } from "./charts.js";

const PAGE = 50;
export const SHORT = { privilege: "권한·계정 변경", high: "등급 7 이상", spread: "여러 서버", new_rule: "첫 탐지" };

export async function showQueue(params, current) {
  const data = await api(`incidents?${params}`);
  if (!current()) return;
  document.title = "전체 사건 - Security Log Workbench";
  const { overview } = shared, offset = Number(params.get("offset") || 0), state = params.get("state") || "";
  const link = (changes) => { const next = new URLSearchParams(params); for (const [k, v] of Object.entries({ offset: "", ...changes })) v ? next.set(k, v) : next.delete(k); return `#/queue${next.size ? `?${next}` : ""}`; };
  const go = (changes) => { location.hash = link(changes); };
  const pick = (name, text, options) => h("label", { cls: "field" }, h("span", {}, text), h("select", { id: `pick-${name}`, onchange: (e) => go({ [name]: e.target.value }) },
    options.map(([value, t]) => h("option", { value, selected: (params.get(name) || options[0][0]) === value }, t))));
  const total = Object.values(overview.states).reduce((a, b) => a + b, 0), filtered = [...params.keys()].some((k) => !["sort", "offset"].includes(k));
  const preview = h("div", { cls: "scroll" });
  let chosen = null;
  const rows = data.items.map((i) => {
    const row = h("li", { cls: "incident" },
      h("a", { cls: "open", href: `#/incident/${i.id}`, onfocus: () => choose(i, row) }, h("span", { cls: "number" }, `#${i.id}`), h("span", { cls: "where" }, h("b", {}, i.server_name || i.server), h("span", { cls: "small soft" }, i.server_role || "자산 목록에 없음"))),
      h("div", { cls: "what" }, i.reasons.length ? h("ul", { cls: "tags" }, i.reasons.map((r) => h("li", { cls: r.key, title: `${r.text}: ${r.detail}` }, SHORT[r.key]))) : h("span", { cls: "small soft" }, i.rules[0]?.text)),
      h("div", { cls: "when small" }, span(i.begin, i.end), h("span", { cls: "soft" }, duration(i.end - i.begin))),
      spark(data.shapes[i.id] || [], `사건 #${i.id}의 시간별 경보 모양`),
      h("div", { cls: "amount" }, h("b", {}, num(i.alerts)), h("span", { cls: "small soft" }, "경보")), levelMark(i.max_level, i.copy_max_level), stateMark(i));
    // Choosing needs a click. Following the pointer would swap the preview on the way to its button and open another incident.
    row.addEventListener("click", (e) => { if (e.target.closest("a")) return; preview.offsetParent ? choose(i, row) : location.hash = `#/incident/${i.id}`; });
    return row;
  });
  function choose(i, row) {
    if (chosen === i) return;
    chosen = i; for (const r of rows) r.classList.toggle("chosen", r === row);
    fill(preview, h("div", { cls: "row between" }, h("h2", {}, `사건 #${i.id}`), stateMark(i)),
      h("p", {}, i.server_name || i.server, h("span", { cls: "soft" }, ` ${i.server_role || "자산 목록에 없음"}`)),
      h("a", { cls: "act button", href: `#/incident/${i.id}` }, i.state === "new" ? "조사 시작" : "사건 열기"),
      h("h3", {}, "먼저 볼 이유"), reasonList(i.reasons), h("h3", {}, "주요 탐지"),
      h("ul", { cls: "detections" }, i.rules.map((r) => h("li", {}, levelMark(r.level), h("div", {}, r.text), h("b", {}, num(r.n))))),
      h("dl", { cls: "fields" }, [["기간", `${span(i.begin, i.end)} UTC`], ["경보", `${num(i.alerts)}건, 사본 추정 ${num(i.copies)}건`], ["연결된 사건", `${i.linked}개`], ["마지막 판단", i.decision ? overview.labels.decisions[i.decision] : "없음"]].map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])));
  }
  const begin = Number(params.get("begin")) || null, end = Number(params.get("end")) || null;
  show(h("div", { cls: "title" }, h("h1", {}, "전체 사건"), h("p", { cls: "soft" }, `같은 서버에서 ${overview.source.gap_seconds / 60}분 안에 이어진 경보를 사건 하나로 묶었습니다.`)),
    h("nav", { cls: "tabs", "aria-label": "상태별 사건" }, [["", "전체", total], ...Object.entries(STATES).map(([k, v]) => [k, v, overview.states[k] || 0])]
      .map(([key, text, count]) => h("a", { href: link({ state: key }), "aria-current": key === state ? "true" : null }, text, h("b", {}, num(count))))),
    h("form", { cls: "glass filters", role: "search", onsubmit: (e) => { e.preventDefault(); go({ q: $("pick-q").value.trim(), begin: fromInput($("pick-begin").value) || "", end: fromEnd($("pick-end").value) || "" }); } },
      h("label", { cls: "field wide" }, h("span", {}, "찾기"), h("input", { id: "pick-q", type: "search", maxlength: 200, value: params.get("q") || "", placeholder: "탐지 이름, IP, 계정, #사건 번호" })),
      pick("server", "서버", [["", "모든 서버"], ...overview.servers.map((s) => [s.ip, s.name || s.ip])]),
      pick("reason", "먼저 볼 이유", [["", "모두"], ...Object.entries(overview.labels.reasons)]),
      pick("level", "최고 등급", [["", "모두"], ["5", "5 이상"], ["7", "7 이상"], ["10", "10 이상"]]),
      h("label", { cls: "field" }, h("span", {}, "시작 (UTC)"), h("input", { id: "pick-begin", ...TIME, value: toInput(begin) })),
      h("label", { cls: "field" }, h("span", {}, "끝 (UTC)"), h("input", { id: "pick-end", ...TIME, value: toInput(end) })),
      pick("sort", "정렬", [["priority", "먼저 볼 순"], ["level", "등급 높은 순"], ["recent", "최근 순"], ["time", "오래된 순"], ["alerts", "경보 많은 순"]]),
      h("button", { cls: "act" }, "찾기"), filtered && h("a", { cls: "more", href: "#/queue" }, "조건 지우기")),
    h("div", { cls: "split" }, h("section", { cls: "glass read list", "aria-label": "사건 목록" },
      rows.length ? h("ol", {}, rows) : h("p", { cls: "empty" }, "조건에 맞는 사건이 없습니다. 조건을 지우거나 기간을 넓혀 보십시오."),
      h("div", { cls: "row between pad small" }, h("p", { cls: "soft" }, data.total ? `${num(data.total)}개 중 ${num(offset + 1)}–${num(offset + rows.length)}` : "0개"),
        h("div", { cls: "row" }, offset > 0 && h("a", { href: link({ offset: String(Math.max(offset - PAGE, 0) || "") }) }, `이전 ${PAGE}개`), offset + rows.length < data.total && h("a", { href: link({ offset: String(offset + PAGE) }) }, `다음 ${PAGE}개`)))), rows.length > 0 && h("aside", { cls: "glass read preview", "aria-label": "고른 사건 미리 보기" }, preview)));
  if (rows.length) choose(data.items[0], rows[0]);
}
