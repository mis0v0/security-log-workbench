// Raw log lookup. Every lookup is recorded by the server with its real outcome,
// so "found nothing" is never confused with "could not look".
import { $, h, num, full, span, toInput, fromInput, fromEnd, TIME, api, explain, announce, show, shared, label, serverName } from "./ui.js";
import { bars } from "./charts.js";

export const lookupMark = (status) => h("span", { cls: `outcome ${status}` }, label("lookups", status));
const EXPLAIN = {
  none: "이 범위의 원문을 모두 조회했고 조건에 맞는 줄이 없습니다.",
  partial: "가진 원문이 요청한 범위를 모두 덮지 않습니다. 빈 구간에 활동이 없었다고 말할 수 없습니다.",
  not_held: "공식 자료에는 이 로그가 있지만 이 컴퓨터에는 없습니다. 활동이 없었다는 뜻이 아닙니다.",
  not_collected: "공식 자료에 이 로그가 없습니다. 이 로그로는 확인할 수 없습니다.",
  unknown: "이 서버의 로그가 수집되었는지 알 수 없습니다. 원본 로그를 불러왔는지도 확인하십시오.",
  failed: "조회를 끝내지 못했습니다. 결과가 없다는 뜻이 아닙니다.",
};

export class LogExplorer {
  constructor({ catalog, servers, incident = null, onPin = null, onLookup = null, start }) {
    Object.assign(this, { catalog, servers, incident, onPin, onLookup });
    this.form = { server: servers[0], log: "", begin: "", end: "", text: "", ...start };
    this.result = null; this.error = ""; this.busy = false; this.root = h("div", { cls: "explorer" }); this.draw();
  }
  logs() {
    const held = (this.catalog?.held || []).filter((x) => x.server === this.form.server), names = new Set(held.map((x) => x.log));
    const rest = (this.catalog?.collected[this.form.server] || []).filter((x) => !names.has(x));
    return { held, rest };
  }
  set(values, run = false) { Object.assign(this.form, values); this.result = null; this.draw(); if (run) return this.run(0); }
  async run(offset) {
    const f = this.form, begin = fromInput(f.begin), end = fromEnd(f.end);
    if (begin === null || end === null) { this.error = "시작과 끝 시각을 모두 적으십시오."; return this.draw(); }
    this.busy = true; this.error = ""; this.draw();
    try {
      const result = await api("raw/lookup", { incident: this.incident, server: f.server, log: f.log, begin, end, text: f.text, offset });
      if (offset && this.result) result.rows = [...this.result.rows, ...result.rows];
      this.result = result; this.onLookup?.(result); announce(`${label("lookups", result.status)}, ${result.total}줄`);
    } catch (error) { this.error = explain(error); }
    this.busy = false; this.draw();
  }
  draw() {
    const f = this.form, { held, rest } = this.logs();
    if (!f.log || ![...held.map((x) => x.log), ...rest].includes(f.log)) f.log = held.find((x) => x.log.startsWith("auth"))?.log || held[0]?.log || rest[0] || f.log || "auth.log";
    const entry = held.find((x) => x.log === f.log), focus = document.activeElement?.id;
    const input = (name, text, props) => h("label", { cls: "field" }, h("span", {}, text), h("input", { id: `log-${name}`, value: f[name], oninput: (e) => { f[name] = e.target.value; }, ...props }));
    this.root.replaceChildren(...[
      h("form", { cls: "lookup", onsubmit: (e) => { e.preventDefault(); this.run(0); } },
        h("label", { cls: "field" }, h("span", {}, "서버"), h("select", { id: "log-server", onchange: (e) => this.set({ server: e.target.value, log: "" }) }, this.servers.map((s) => h("option", { value: s, selected: s === f.server }, serverName(s))))),
        h("label", { cls: "field wide" }, h("span", {}, "로그"), h("select", { id: "log-name", onchange: (e) => this.set({ log: e.target.value }) },
          held.length > 0 && h("optgroup", { label: "이 컴퓨터에 원문 있음" }, held.map((x) => h("option", { value: x.log, selected: x.log === f.log }, `${x.log} (${num(x.lines)}줄)`))),
          rest.length > 0 && h("optgroup", { label: "수집되었지만 원문 없음" }, rest.map((x) => h("option", { value: x, selected: x === f.log }, x))),
          !held.length && !rest.length && h("option", { value: f.log }, f.log))),
        input("begin", "시작 (UTC)", TIME), input("end", "끝 (UTC)", TIME),
        input("text", "찾을 글자 (선택)", { maxlength: 200, placeholder: "IP, 계정, 경로" }),
        h("button", { cls: "act", id: "log-run", disabled: this.busy }, this.busy ? "조회 중" : "조회")),
      entry && h("p", { cls: "small soft" }, `가진 원문: ${span(entry.first, entry.last)}${entry.complete ? "" : ". 중간 파일이 빠져 있음"}`),
      !this.catalog && h("p", { cls: "why" }, "원본 로그를 아직 불러오지 않았습니다. 터미널에서 python -m app.soc.rawlog를 실행하면 조회할 수 있습니다."),
      this.error && h("p", { cls: "error", role: "alert" }, this.error),
      this.result && this.view(this.result)].flat().filter(Boolean));
    if (focus && focus.startsWith("log-")) $(focus)?.focus({ preventScroll: true });
  }
  view(r) {
    const silent = r.alerted === null ? null : r.total - r.alerted;
    return h("section", { cls: "result", "aria-label": "조회 결과" },
      h("div", { cls: "row" }, lookupMark(r.status), ["found", "none", "partial"].includes(r.status) && h("b", {}, `${num(r.total)}줄`), h("span", { cls: "small soft" }, `조회 기록 ${r.id}번`)),
      EXPLAIN[r.status] && h("p", { cls: "small" }, EXPLAIN[r.status]),
      r.status === "partial" && r.covered && h("p", { cls: "small soft" }, `실제로 조회된 구간: ${span(...r.covered)}`),
      r.histogram && r.total > 0 && [
        h("p", { cls: "compare" }, h("span", {}, h("b", {}, num(r.alerted)), " 줄에 경보가 있음"), h("span", { cls: "silent-lines" }, h("b", {}, num(silent)), " 줄에 경보가 없음")),
        bars(r.histogram, r.begin, [{ key: "alerted", cls: "low", text: "경보가 있는 줄" }, { key: "silent", cls: "quiet", text: "경보가 없는 줄" }])],
      r.rows.length > 0 && h("ol", { cls: "lines", tabindex: 0, "aria-label": "원본 로그" }, r.rows.map((row) => h("li", { cls: row.alerts.length ? "alerted" : "" },
        h("div", { cls: "meta" }, h("span", {}, row.ts ? full(row.ts) : "시각 없음"), h("span", { title: `${row.path} ${row.no}행` }, `${row.no}행`),
          row.alerts.length ? h("span", { cls: "hit" }, `경보 ${row.alerts[0].rule_id}, 등급 ${row.alerts[0].level}`) : h("span", {}, "경보 없음"),
          this.onPin && h("button", { type: "button", cls: "plain", onclick: () => this.onPin(row) }, "근거로 추가")),
        h("code", {}, row.text)))),
      r.rows.length < r.total && h("button", { type: "button", id: "log-more", disabled: this.busy, onclick: () => this.run(r.rows.length) }, `${num(r.total - r.rows.length)}줄 남음, 다음 100줄`));
  }
}

export async function showLogs(params, current) {
  const { catalog } = await api("raw");
  if (!current()) return;
  document.title = "원본 로그 - Security Log Workbench";
  const servers = [...new Set([...shared.overview.servers.map((s) => s.ip), ...Object.keys(catalog?.collected || {}).filter((ip) => shared.overview.servers.some((s) => s.ip === ip))])];
  const first = shared.overview.period, server = servers.includes(params.get("server")) ? params.get("server") : catalog?.held[0]?.server || servers[0];
  const explorer = new LogExplorer({ catalog, servers, start: { server, log: params.get("log") || "", text: params.get("q") || "",
    begin: toInput(Number(params.get("begin")) || first[0]), end: toInput(Number(params.get("end")) || first[1]) } });
  show(h("div", { cls: "title" }, h("h1", {}, "원본 로그"), h("p", { cls: "soft" }, "원문을 읽기 전용으로 조회하고, 같은 내용의 경보가 있는지 비교합니다. 조회 시도는 실패까지 모두 기록됩니다.")),
    h("section", { cls: "glass pad" }, explorer.root),
    catalog && h("section", { cls: "glass pad shelf" }, h("h2", {}, "이 컴퓨터에 있는 원문"),
      h("div", { cls: "shelves" }, servers.filter((s) => catalog.held.some((x) => x.server === s)).map((s) => h("div", {}, h("h3", {}, serverName(s)),
        h("ul", { cls: "chips" }, catalog.held.filter((x) => x.server === s).map((x) => h("li", {}, h("button", { type: "button", cls: "chip", title: span(x.first, x.last),
          onclick: () => { explorer.set({ server: s, log: x.log }); $("log-run").focus(); scrollTo({ top: 0 }); } }, x.log, h("span", { cls: "soft" }, ` ${num(x.lines)}줄`))))))))),
    catalog && h("p", { cls: "small soft" }, `${catalog.source.dataset}, ${catalog.source.license}. 이 컴퓨터에서 비상업 연구용으로만 조회합니다.`));
}
