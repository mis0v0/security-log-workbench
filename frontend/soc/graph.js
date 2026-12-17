// The hologram. It draws relations that alerts recorded, not a network diagram:
// position shows only the zone in the asset list, and distance means nothing.
import { h, num } from "./ui.js";

const d3 = globalThis.d3, CELL = 136, COS = Math.sqrt(3) / 2;
const flat = (x, y, z = 0) => [(x - y) * COS, (x + y) / 2 - z];
const points = (list) => list.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ");
const ZONES = { external: "외부망", dmz: "DMZ", intranet: "사내망", unlisted: "자산 목록에 없음", account: "계정" };
export const KINDS = {
  packet: "통신 패킷 관측", record: "로그에 출발지로 기록", account: "계정 기록", switch: "계정 전환", joined: "함께 조사하기로 함", candidate: "연결 후보 (추정)" };

// ---- 장비: 등각 상자를 쌓아 그린다 ----
function box(x, y, z, w, d, height, extra = "") {
  const top = [flat(x, y, z + height), flat(x + w, y, z + height), flat(x + w, y + d, z + height), flat(x, y + d, z + height)];
  const left = [flat(x, y + d, z + height), flat(x + w, y + d, z + height), flat(x + w, y + d, z), flat(x, y + d, z)];
  const right = [flat(x + w, y, z + height), flat(x + w, y + d, z + height), flat(x + w, y + d, z), flat(x + w, y, z)];
  return [["left", left], ["right", right], ["top", top]].map(([face, p]) => h("polygon", { cls: `face ${face} ${extra}`, points: points(p) }));
}
// A line on the left (front) face of a box whose front is at y.
const front = (x1, z1, x2, z2, y, cls = "detail") => { const [a, b] = flat(x1, y, z1), [c, d] = flat(x2, y, z2); return h("line", { cls, x1: a, y1: b, x2: c, y2: d }); };
const side = (y1, z1, y2, z2, x, cls = "detail") => { const [a, b] = flat(x, y1, z1), [c, d] = flat(x, y2, z2); return h("line", { cls, x1: a, y1: b, x2: c, y2: d }); };

const DEVICES = {
  server: () => [box(-17, -17, 4, 34, 34, 66), [16, 27, 38, 49, 60].map((z) => [front(-12, z, 5, z, 17), front(10, z, 12, z, 17, "led"), side(12, z, -12, z, 17)])],
  storage: () => [0, 1, 2].map((i) => [box(-22, -18, 4 + i * 19, 44, 36, 15), front(-17, 11 + i * 19, 4, 11 + i * 19, 18), front(13, 11 + i * 19, 16, 11 + i * 19, 18, "led")]),
  mail: () => [box(-17, -17, 4, 34, 34, 46), [14, 24].map((z) => front(-12, z, 12, z, 17)),
    h("path", { cls: "badge-shape", d: "M-21-88H21V-62H-21ZM-21-88 0-72 21-88" })],
  firewall: () => [box(-30, -7, 4, 60, 14, 54), [17, 31, 45].map((z) => front(-30, z, 30, z, 7)),
    [[-10, 4, 17], [12, 4, 17], [-20, 17, 31], [2, 17, 31], [22, 17, 31], [-10, 31, 45], [12, 31, 45], [-20, 45, 58], [2, 45, 58], [22, 45, 58]].map(([x, a, b]) => front(x, a, x, b, 7))],
  vpn: () => [box(-26, -9, 4, 12, 18, 50), box(14, -9, 4, 12, 18, 50), box(-26, -9, 54, 52, 18, 11),
    h("ellipse", { cls: "portal", cx: 4, cy: -27, rx: 11, ry: 21 }), h("ellipse", { cls: "portal inner", cx: 4, cy: -27, rx: 6, ry: 13 })],
  workstation: () => [box(-14, -6, 4, 28, 14, 3), box(-22, -3, 14, 44, 5, 32), front(-17, 19, 17, 19, 2), front(-17, 41, 8, 41, 2)],
  account: () => [h("circle", { cls: "face person", cx: 0, cy: -52, r: 12 }), h("path", { cls: "face person", d: "M-22-6C-22-28-14-36 0-36S22-28 22-6C12 1-12 1-22-6Z" })],
  cloud: () => [h("path", { cls: "face person", d: "M-26-14C-40-14-40-36-25-37-24-56 3-62 10-46 24-54 36-40 28-30 40-26 36-14 26-14Z" }), h("path", { cls: "detail", d: "M-17-24H18M-10-34H12" })],
  unknown: () => [box(-17, -17, 4, 34, 34, 34, "hollow"), h("text", { cls: "question", x: 0, y: -16 }, "?")],
};

const sized = (n) => { const cols = Math.ceil(Math.sqrt(n * 1.2)); return [cols, Math.ceil(n / cols)]; };
const RANK = ["firewall", "vpn", "server", "mail", "storage", "cloud", "unknown", "account", "workstation"];

// Zones tile around a centre zone like a pinwheel, so platforms never overlap.
function place(nodes) {
  const zones = {}, GAP = .5;
  for (const n of nodes) (zones[n.zone] ||= { id: n.zone, nodes: [] }).nodes.push(n);
  for (const z of Object.values(zones)) {
    [z.cols, z.rows] = sized(z.nodes.length);
    z.nodes.sort((a, b) => RANK.indexOf(a.kind) - RANK.indexOf(b.kind) || a.label.localeCompare(b.label));
  }
  const order = ["dmz", "intranet", "external", "unlisted", "account"].filter((n) => zones[n]), centre = zones[order[0]];
  if (!centre) return [];
  const over = (a, b) => Math.max(0, (a - b) / 2);
  const sides = {
    external: (z) => [-(centre.cols + z.cols) / 2 - GAP, over(z.rows, centre.rows)],
    intranet: (z) => [-over(z.cols, centre.cols), -(centre.rows + z.rows) / 2 - GAP],
    unlisted: (z) => [over(z.cols, centre.cols), (centre.rows + z.rows) / 2 + GAP],
    account: (z) => [(centre.cols + z.cols) / 2 + GAP, -over(z.rows, centre.rows)] };
  for (const name of order) {
    const z = zones[name], [gx, gy] = z === centre ? [0, 0] : sides[name](z);
    [z.x, z.y] = flat(gx * CELL, gy * CELL);
    z.nodes.forEach((n, i) => {
      const [dx, dy] = flat((i % z.cols + .5 - z.cols / 2) * CELL, (Math.floor(i / z.cols) + .5 - z.rows / 2) * CELL);
      n.x = z.x + dx; n.y = z.y + dy;
    });
  }
  return Object.values(zones);
}

export class Hologram {
  // onSelect receives {type: "node"|"edge", item} or null.
  constructor({ onSelect, insets = () => ({}), label, counts = true }) {
    this.onSelect = onSelect; this.counts = counts; this.insets = insets;
    this.moved = new Map(); this.selected = null; this.nodes = []; this.edges = []; this.k = 1; this.search = "";
    this.world = h("g", {}); this.floor = h("g", {}); this.lines = h("g", {}); this.things = h("g", {}); this.tags = h("g", { cls: "tags-layer" });
    this.world.append(this.floor, this.lines, this.things, this.tags);
    const defs = h("defs", {}, [["cy", "#62f3f5"], ["vi", "#b08bff"], ["gr", "#b9c9de"], ["co", "#ff8a8a"]].flatMap(([id, color]) => [
      h("radialGradient", { id: `halo-${id}` }, h("stop", { offset: 0, "stop-color": color, "stop-opacity": .55 }), h("stop", { offset: .45, "stop-color": color, "stop-opacity": .16 }), h("stop", { offset: 1, "stop-color": color, "stop-opacity": 0 })),
      h("linearGradient", { id: `beam-${id}`, x2: 0, y2: 1 }, h("stop", { offset: 0, "stop-color": color, "stop-opacity": 0 }), h("stop", { offset: 1, "stop-color": color, "stop-opacity": .34 }))]));
    this.svg = h("svg", { cls: "hologram", role: "group", "aria-label": label }, defs, this.world);
    this.zoom = d3.zoom().scaleExtent([.25, 3]).on("zoom", (e) => {
      this.world.setAttribute("transform", e.transform); if (e.transform.k !== this.k) { this.k = e.transform.k; this.svg.style.setProperty("--unscale", 1 / this.k); }
    });
    d3.select(this.svg).call(this.zoom).on("dblclick.zoom", null).on("click", (e) => { if (e.target === this.svg || e.target.closest(".zone")) this.select(null); });
    this.pace = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1;
    const step = (k) => d3.select(this.svg).transition().duration(220 * this.pace).call(this.zoom.scaleBy, k);
    this.controls = h("div", { cls: "zoomer", role: "group", "aria-label": "그래프 확대" },
      h("button", { type: "button", "aria-label": "확대", onclick: () => step(1.35) }, "+"), h("button", { type: "button", "aria-label": "축소", onclick: () => step(1 / 1.35) }, "−"),
      h("button", { type: "button", onclick: () => { this.moved.clear(); this.render(); this.fit(true); } }, "처음 배치"));
    this.root = h("div", { cls: "holo" }, this.svg, this.controls);
    new ResizeObserver(() => { const w = this.root.clientWidth, t = this.root.clientHeight; if (w && t && (w !== this.w || t !== this.t)) { this.w = w; this.t = t; this.svg.setAttribute("viewBox", `0 0 ${w} ${t}`); this.fit(); } }).observe(this.root);
  }

  setData(nodes, edges) {
    const before = this.nodes.map((n) => n.id).join("\n");
    this.nodes = nodes.map((n) => ({ ...n })); this.edges = edges.map((e) => ({ ...e, key: `${e.kind}|${e.a}|${e.b}` }));
    if (this.selected && !this.find(this.selected)) { this.selected = null; this.onSelect(null); }
    this.render();
    if (before !== this.nodes.map((n) => n.id).join("\n")) this.fit(Boolean(before));
  }
  find(s) { return s.type === "node" ? this.nodes.find((n) => n.id === s.key) : this.edges.find((e) => e.key === s.key); }

  select(target, tell = true) {
    this.selected = target; this.emphasise();
    if (tell) this.onSelect(target && { type: target.type, item: this.find(target) });
  }
  // Keep what matters bright: the selection and its neighbours, or search hits.
  emphasise(hint = null) {
    const s = hint || this.selected, near = new Set(), lit = new Set();
    if (s?.type === "node") { near.add(s.key); for (const e of this.edges) if (e.a === s.key || e.b === s.key) { near.add(e.a); near.add(e.b); lit.add(e.key); } }
    if (s?.type === "edge") { const e = this.find(s); if (e) { near.add(e.a); near.add(e.b); lit.add(e.key); } }
    const text = this.search.trim().toLowerCase();
    const hits = text && new Set(this.nodes.filter((n) => [n.label, n.role || "", ...n.ips].some((v) => v.toLowerCase().includes(text))).map((n) => n.id));
    for (const g of this.things.children) {
      const id = g.dataset.id;
      g.classList.toggle("faint", s ? !near.has(id) : Boolean(hits) && !hits.has(id));
      g.classList.toggle("chosen", s?.type === "node" && s.key === id); g.setAttribute("aria-pressed", String(s?.type === "node" && s.key === id));
    }
    for (const g of this.lines.children) {
      g.classList.toggle("faint", s ? !lit.has(g.dataset.key) : Boolean(hits)); g.classList.toggle("chosen", s?.type === "edge" && s.key === g.dataset.key);
      g.classList.toggle("near", lit.has(g.dataset.key));
    }
    for (const g of this.tags.children) g.classList.toggle("shown", lit.has(g.dataset.key));
    return hits ? hits.size : null;
  }
  find_text(text) { this.search = text; return this.emphasise(); }

  render() {
    const zones = place(this.nodes), at = new Map(this.nodes.map((n) => [n.id, n]));
    for (const n of this.nodes) { const m = this.moved.get(n.id); if (m) [n.x, n.y] = m; }
    this.zones = zones; this.floor.replaceChildren(...zones.map((z) => this.zone(z)));
    const pairs = new Map(), focus = document.activeElement?.dataset?.id;
    this.tags.replaceChildren();
    this.lines.replaceChildren(...this.edges.filter((e) => at.has(e.a) && at.has(e.b)).map((e) => {
      const key = `${e.a}|${e.b}`, lane = pairs.get(key) || 0; pairs.set(key, lane + 1);
      e.from = at.get(e.a); e.to = at.get(e.b); e.lane = lane; return this.edge(e);
    }));
    this.things.replaceChildren(...[...this.nodes].sort((a, b) => a.y - b.y).map((n) => this.node(n)));
    this.emphasise();
    if (focus) [...this.things.children].find((g) => g.dataset.id === focus)?.focus({ preventScroll: true });
  }

  zone(z) {
    const w = z.cols * CELL / 2 + 8, d = z.rows * CELL / 2 + 8, shift = (p) => [p[0] + z.x, p[1] + z.y + 4];
    const ring = (o, lift = 0) => [flat(-w - o, -d - o, lift), flat(w + o, -d - o, lift), flat(w + o, d + o, lift), flat(-w - o, d + o, lift)].map(shift);
    const grid = [];
    for (let i = 1; i < z.cols * 2; i++) grid.push([flat(-w + i * CELL / 2 + 8, -d), flat(-w + i * CELL / 2 + 8, d)]);
    for (let i = 1; i < z.rows * 2; i++) grid.push([flat(-w, -d + i * CELL / 2 + 8), flat(w, -d + i * CELL / 2 + 8)]);
    const [lx, ly] = shift(flat(-w + 6, d + 26));
    return h("g", { cls: `zone ${z.id}` }, h("polygon", { cls: "under", points: points(ring(0, -12)) }), h("polygon", { cls: "slab", points: points(ring(0)) }),
      grid.map(([a, b]) => { const [p, q] = [shift(a), shift(b)]; return h("line", { x1: p[0], y1: p[1], x2: q[0], y2: q[1] }); }),
      h("text", { transform: `matrix(.866 .5 0 1 ${lx} ${ly})` }, ZONES[z.id] || z.id));
  }

  shape(e) {
    const { x: x1, y: y1 } = e.from, { x: x2, y: y2 } = e.to, dx = x2 - x1, dy = y2 - y1, length = Math.hypot(dx, dy) || 1;
    const bend = Math.min(length * .16, 70) + e.lane * 30, mx = (x1 + x2) / 2, my = (y1 + y2) / 2 - bend;
    const t = (p) => [(1 - p) ** 2 * x1 + 2 * p * (1 - p) * mx + p * p * x2, (1 - p) ** 2 * y1 + 2 * p * (1 - p) * my + p * p * y2];
    return { d: `M${x1},${y1}Q${mx},${my} ${x2},${y2}`, t };
  }
  edge(e) {
    const { d, t } = this.shape(e), width = 1.2 + Math.log10((e.n || 1) + 1) * .9;
    const pick = (event) => { event.stopPropagation(); this.select({ type: "edge", key: e.key }); };
    const g = h("g", { cls: `edge ${e.kind} ${e.high ? "high" : ""}`, onclick: pick },
      h("path", { cls: "glow", d, "stroke-width": width + 6 }), h("path", { cls: "core", d, "stroke-width": width }), h("path", { cls: "grab", d }));
    g.dataset.key = e.key;
    // Only log records name a source and a server, so only they get a direction mark.
    if (e.kind === "record" || e.kind === "switch") {
      const toB = e.forward * 2 >= e.n, [x, y] = t(toB ? .62 : .38), [px, py] = t(toB ? .58 : .42), turn = Math.atan2(y - py, x - px) * 180 / Math.PI;
      g.append(h("path", { cls: "chevron", d: "M-5-5 4 0-5 5", transform: `translate(${x} ${y}) rotate(${turn})` }));
    }
    const text = e.n ? `${num(e.n)}건` : KINDS[e.kind];
    const [tx, ty] = t(.5 - e.lane * .16), tag = h("g", { transform: `translate(${tx} ${ty})`, cls: `edge ${e.kind}` }, h("g", { cls: "tag" }, h("rect", { x: -(text.length * 4.6 + 9), y: -11, width: text.length * 9.2 + 18, height: 22, rx: 11 }), h("text", { y: 4.5 }, text)));
    tag.dataset.key = e.key;
    [...this.tags.children].find((x) => x.dataset.key === e.key)?.remove(); this.tags.append(tag);
    g.addEventListener("pointerenter", () => tag.classList.add("hover")); g.addEventListener("pointerleave", () => tag.classList.remove("hover"));
    return g;
  }

  node(n) {
    const tone = n.kind === "account" || n.kind === "firewall" || n.kind === "vpn" ? "vi" : n.listed || n.kind === "cloud" ? "cy" : "gr";
    const wide = Math.max(n.label.length * 7.4 + 14, 60), count = n.alerts ? `경보 ${num(n.alerts)}` : this.counts ? n.incidents ? `사건 ${num(n.incidents)}` : "기록 없음" : "";
    const g = h("g", { cls: `thing ${tone} ${n.listed || n.kind === "cloud" ? "" : "unlisted"} ${n.incidents ? "" : "silent"}`, tabindex: 0, role: "button",
      "aria-label": `${n.label} ${count}, ${n.role || ""}${n.high ? `, 등급 7 이상 ${n.high}건` : ""}`, transform: `translate(${n.x} ${n.y})` },
      h("ellipse", { cls: "halo", rx: 74, ry: 43, fill: `url(#halo-${tone})` }),
      h("path", { cls: "beam", d: "M-38 0-30-84H30L38 0Z", fill: `url(#beam-${tone})` }),
      h("ellipse", { cls: "ring outer", rx: 42, ry: 24 }), h("ellipse", { cls: "ring", rx: 34, ry: 19.500 }), h("ellipse", { cls: "scan", rx: 42, ry: 24 }),
      h("g", { cls: "device", "aria-hidden": "true" }, (DEVICES[n.kind] || DEVICES.server)()),
      n.high > 0 && h("g", { cls: "alarm", transform: "translate(30 -70)" }, h("path", { d: "M0-12 12 0 0 12-12 0Z" }), h("path", { cls: "bang", d: "M0-5V1M0 4.500V5" })),
      h("g", { transform: "translate(0 33)" }, h("g", { cls: "name" }, h("rect", { x: -wide / 2, y: -10, width: wide, height: count ? 33 : 20, rx: 8 }), h("text", { y: 4 }, n.label), " ", count && h("text", { cls: "sub", y: 18 }, count))));
    g.dataset.id = n.id;
    const pick = () => this.select({ type: "node", key: n.id });
    g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
    g.addEventListener("click", (e) => { e.stopPropagation(); pick(); });
    d3.select(g).call(d3.drag().clickDistance(4).container(this.world).on("drag", (e) => {
      n.x += e.dx; n.y += e.dy; this.moved.set(n.id, [n.x, n.y]); g.setAttribute("transform", `translate(${n.x} ${n.y})`);
      for (const line of [...this.lines.children]) { const edge = this.edges.find((x) => x.key === line.dataset.key); if (edge && (edge.from === n || edge.to === n)) line.replaceWith(this.edge(edge)); }
      this.emphasise();
    }));
    return g;
  }

  fit(smooth = false) {
    if (!this.w || !this.nodes.length) return;
    const pad = { left: 16, right: 16, top: 52, bottom: 16, ...this.insets() }, xs = this.nodes.map((n) => n.x), ys = this.nodes.map((n) => n.y);
    for (const z of this.zones) for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const [x, y] = flat(a * z.cols * CELL / 2, b * z.rows * CELL / 2); xs.push(z.x + x); ys.push(z.y + y); }
    const x0 = Math.min(...xs) - 24, x1 = Math.max(...xs) + 24, y0 = Math.min(...this.nodes.map((n) => n.y - 92), ...ys), y1 = Math.max(...ys) + 26;
    const w = Math.max(this.w - pad.left - pad.right, 200), t = Math.max(this.t - pad.top - pad.bottom, 160);
    const k = Math.min(w / (x1 - x0), t / (y1 - y0), 1.25);
    const to = d3.zoomIdentity.translate(pad.left + w / 2 - k * (x0 + x1) / 2, pad.top + t / 2 - k * (y0 + y1) / 2).scale(k);
    (smooth ? d3.select(this.svg).transition().duration(420 * this.pace) : d3.select(this.svg)).call(this.zoom.transform, to);
  }
}

// Everything the records say about the selection, as a list that leads onward.
export function relationList(graph, key, onPick) {
  const at = new Map(graph.nodes.map((n) => [n.id, n]));
  const mine = graph.edges.filter((e) => e.a === key || e.b === key).sort((a, b) => (b.n || 0) - (a.n || 0));
  return h("ul", { cls: "relations" }, mine.map((e) => h("li", {}, h("button", { type: "button", onclick: () => onPick({ type: "edge", key: `${e.kind}|${e.a}|${e.b}` }) },
    h("i", { cls: `swatch ${e.kind}` }), h("span", {}, at.get(e.a === key ? e.b : e.a)?.label), h("span", { cls: "soft" }, KINDS[e.kind]), h("b", {}, e.n ? num(e.n) : "")))));
}
export const legend = (kinds) => h("ul", { cls: "legend" }, kinds.map((k) => h("li", {}, h("i", { cls: `swatch ${k}` }), KINDS[k])));
