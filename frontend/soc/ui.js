// Alert and log text is untrusted. Nothing here parses HTML: h() only creates text nodes.
export const $ = (id) => document.getElementById(id);
const SVG = new Set(["svg", "g", "rect", "line", "path", "title", "circle", "ellipse", "polygon", "polyline", "text", "tspan", "defs",
  "linearGradient", "radialGradient", "stop", "clipPath"]);

export function h(tag, props = {}, ...children) {
  const node = SVG.has(tag) ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (["value", "checked", "disabled", "open"].includes(key)) node[key] = value;
    else node.setAttribute(key === "cls" ? "class" : key, value === true ? "" : value);
  }
  node.append(...children.flat(4).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

// replaceChildren() would print "false" and "null"; this skips them like h() does.
export const fill = (node, ...children) => node.replaceChildren(...children.flat(4).filter((c) => c !== null && c !== undefined && c !== false));
export const num = (n) => Number(n).toLocaleString("ko-KR");
export const iso = (ts) => new Date(ts * 1000).toISOString();
export const day = (ts) => iso(ts).slice(5, 10);
export const time = (ts) => iso(ts).slice(11, 19);
export const full = (ts) => `${day(ts)} ${time(ts)}`;
export const span = (a, b) => `${full(a)} – ${day(a) === day(b) ? time(b) : full(b)}`;
export function duration(seconds) {
  const s = Math.round(Math.abs(seconds));
  if (s < 60) return `${s}초`;
  if (s < 3600) return `${Math.floor(s / 60)}분${s % 60 ? ` ${s % 60}초` : ""}`;
  const m = Math.round((s % 3600) / 60);
  return `${Math.floor(s / 3600)}시간${m ? ` ${m}분` : ""}`;
}
// Plain 24-hour text boxes: analysts paste log times, and Safari's date box shows today's date when it is empty.
export const TIME = { type: "text", inputmode: "numeric", placeholder: "2022-01-24 03:56:47", pattern: "\\d{4}-\\d{2}-\\d{2}[ T]\\d{2}:\\d{2}(:\\d{2})?", title: "연-월-일 시:분:초 (UTC)", autocomplete: "off" };
export const toInput = (ts) => (ts === null || ts === undefined ? "" : iso(ts).slice(0, 19).replace("T", " "));
export const fromInput = (text) => { const t = Date.parse(`${text.trim().replace(" ", "T")}Z`); return text && !Number.isNaN(t) ? t / 1000 : null; };
// A time box has whole seconds; the end box includes the second it names.
export const fromEnd = (text) => { const t = fromInput(text); return t === null || t % 1 ? t : t + 0.999; };

export const STATES = { new: "새 사건", investigating: "조사 중", handed_off: "이관됨", closed: "종결" };

export async function api(path, body) {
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
export const query = (values) => new URLSearchParams(Object.entries(values).filter(([, v]) => v !== null && v !== undefined && v !== "")).toString();
export const explain = (error) => [error.message || String(error), ...(error.reasons || [])].join("\n");
export function notice(text) { $("notice").textContent = text || ""; $("notice").hidden = !text; }
export const announce = (text) => { $("live").textContent = text; };
export const show = (...nodes) => $("main").replaceChildren(...nodes.flat().filter(Boolean));

// "from" is the list the analyst came from, with its filters and selection, so an incident can lead back to it.
export const shared = { overview: null, from: "#/" };
export const label = (group, key) => shared.overview.labels[group][key];
export const serverName = (ip) => shared.overview.servers.find((s) => s.ip === ip)?.name || ip;

export function levelMark(level, copyLevel) {
  const kind = level >= 10 ? "top-level" : level >= 7 ? "mid" : "";
  const shape = level >= 10 ? "M6.5 1 12 6.5 6.5 12 1 6.5Z" : level >= 7 ? "M6.5 1.5 12 11.5H1Z" : "M2 6.5H11";
  return h("span", { cls: `level ${kind}` }, h("svg", { viewBox: "0 0 13 13", "aria-hidden": "true" }, h("path", { d: shape })),
    h("span", {}, h("span", { cls: "unit" }, "등급 "), String(level)),
    copyLevel > level && h("span", { cls: "small soft", title: "사본으로 추정한 경보에 붙은 등급이 더 높습니다" }, `사본 ${copyLevel}`));
}
export const stateMark = (item) => h("span", { cls: `state ${item.state}` }, STATES[item.state]);
export const reasonList = (reasons) => h("ul", { cls: "reasons" }, reasons.length
  ? reasons.map((r) => h("li", { cls: r.key }, h("b", {}, r.text), h("span", {}, r.detail)))
  : h("li", { cls: "none" }, "먼저 볼 이유로 정한 조건에 해당하지 않음"));
