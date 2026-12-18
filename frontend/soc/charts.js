// Charts draw recorded counts only. Heights use a square-root scale so that a
// single alert stays visible beside a burst; every chart says so in its caption.
import { h, num, full, day, time, duration } from "./ui.js";

const d3 = globalThis.d3;

export function spark(values, title) {
  const peak = Math.max(...values, 1);
  return h("svg", { cls: "spark", viewBox: `0 0 ${values.length * 4} 26`, preserveAspectRatio: "none", role: "img", "aria-label": title },
    values.map((v, k) => v > 0 && h("rect", { x: k * 4, width: 3, rx: 1, height: Math.max(Math.sqrt(v / peak) * 24, 2), y: 26 - Math.max(Math.sqrt(v / peak) * 24, 2) })));
}

export function bars(histogram, begin, keys) {
  const [low, high] = keys.map((k) => histogram[k.key]), totals = low.map((v, i) => v + high[i]), peak = Math.max(...totals, 1);
  const size = (v) => (v ? Math.max(Math.sqrt(v / peak) * 62, 3) : 0), step = 720 / totals.length;
  return h("figure", { cls: "chart" },
    h("figcaption", {}, keys.map((k) => h("span", { cls: `key ${k.cls}` }, k.text)), h("span", {}, `막대 하나 ${duration(histogram.width)}, 최대 ${num(peak)}건, 제곱근 눈금`)),
    h("svg", { viewBox: "0 0 720 68", preserveAspectRatio: "none", role: "img", "aria-label": `시간대별 ${keys.map((k) => k.text).join(", ")} 수` },
      totals.map((t, k) => {
        if (!t) return null;
        const height = size(t), top = high[k] ? Math.max(height * high[k] / t, 3) : 0;
        return [h("rect", { cls: keys[0].cls, x: k * step + 1, width: step - 2, y: 66 - height, height: Math.max(height - top, 0), rx: 1.5 }),
          h("rect", { cls: keys[1].cls, x: k * step + 1, width: step - 2, y: 66 - top, height: top, rx: 1.5 }),
          h("rect", { cls: "hit", x: k * step, width: step, y: 0, height: 68 },
            h("title", {}, `${full(begin + k * histogram.width)}부터 ${keys.map((x, i) => `${x.text} ${num([low, high][i][k])}`).join(", ")}`))];
      })));
}

// The overview timeline. Dragging selects a time range for everything above it.
export function timeline(series, { onRange }) {
  const end = series.start + series.width * series.low.length; let totals = series.low.map((v, i) => v + series.high[i]);
  const root = h("div", { cls: "timeline" }), svg = d3.select(root).append("svg").attr("role", "img").attr("aria-label", "시간대별 경보 수. 날짜 단추로도 범위를 고를 수 있습니다.");
  const readout = h("p", { cls: "readout small" }), x = d3.scaleLinear().domain([series.start, end]);
  const y = d3.scaleSqrt().domain([0, Math.max(...totals)]);
  const defs = svg.append("defs");
  for (const [id, a, b] of [["fill-low", "#a3c7d3", "#7ba3b2"], ["fill-high", "#ff4d64", "#ff4d64"]]) {
    const g = defs.append("linearGradient").attr("id", id).attr("x2", 0).attr("y2", 1);
    g.append("stop").attr("offset", "0").attr("stop-color", a); g.append("stop").attr("offset", "1").attr("stop-color", b);
  }
  const plot = svg.append("g"), axis = svg.append("g").attr("class", "axis"), brushLayer = svg.append("g").attr("class", "brush");
  let width = 0, HEIGHT = 92, BASE = 72, range = null, brush;
  function draw() {
    BASE = HEIGHT - 20;
    svg.attr("viewBox", `0 0 ${width} ${HEIGHT}`);
    x.range([0, width]); y.range([0, BASE - 8]);
    const step = width / totals.length;
    const data = totals.flatMap((t, i) => {
      const whole = t ? Math.max(y(t), 2) : 0, top = series.high[i] ? Math.max(whole * series.high[i] / t, 3) : 0;
      return [{ cls: "low", i, y: BASE - whole, height: Math.max(whole - top, 0) }, { cls: "high", i, y: BASE - top, height: top }];
    }).filter((b) => b.height);
    plot.selectAll("rect").data(data).join("rect").attr("class", (b) => b.cls).attr("x", (b) => b.i * step + 1).attr("width", Math.max(step - 2, 1))
      .attr("y", (b) => b.y).attr("height", (b) => b.height).attr("rx", Math.min(step / 3, 2.5));
    // A few high alerts inside a tall bar are a sliver, so the hour is marked as well.
    plot.selectAll("path").data(series.high.flatMap((n, i) => (n ? [i] : []))).join("path").attr("class", "flag").attr("d", "M0-4 4 0 0 4-4 0Z")
      .attr("transform", (i) => `translate(${(i + .5) * step} ${Math.max(BASE - y(totals[i]) - 7, 5)})`);
    const days = d3.range(Math.ceil(series.start / 86400) * 86400, end, 86400), ticks = days[0] === series.start ? days : [series.start, ...days];
    axis.selectAll("line").data(ticks).join("line").attr("x1", (t) => x(t) + .5).attr("x2", (t) => x(t) + .5).attr("y1", 0).attr("y2", HEIGHT);
    axis.selectAll("text").data(ticks).join("text").attr("x", (t) => x(t) + 6).attr("y", HEIGHT - 5).text((t) => (width < 520 ? day(t) : `${day(t)} ${time(t).slice(0, 5)}`));
    brush = d3.brushX().extent([[0, 0], [width, BASE]]).on("end", (event) => {
      if (!event.sourceEvent) return;
      if (!event.selection) return set(null, true);
      const snap = (p) => series.start + Math.round((x.invert(p) - series.start) / series.width) * series.width;
      let [a, b] = event.selection.map(snap); if (a === b) b = a + series.width;
      set([a, b], true);
    });
    brushLayer.call(brush); brushLayer.call(brush.move, range && range.map(x));
  }
  function set(next, tell) {
    range = next; if (width) brushLayer.call(brush.move, range && range.map(x));
    root.dispatchEvent(new CustomEvent("range", { detail: range }));
    if (tell) onRange(range);
  }
  svg.on("pointermove", (event) => {
    const i = Math.floor((x.invert(d3.pointer(event, svg.node())[0]) - series.start) / series.width);
    if (i < 0 || i >= totals.length) return;
    readout.textContent = `${full(series.start + i * series.width).slice(0, 11)}부터 ${duration(series.width)}: 경보 ${num(totals[i])}, 등급 7 이상 ${num(series.high[i])}, 새 사건 ${num(series.incidents[i])}`;
  }).on("pointerleave", () => { readout.textContent = hint; });
  const hint = "끌어서 기간 선택. 막대 높이는 제곱근 눈금"; readout.textContent = hint;
  new ResizeObserver(() => { const w = root.clientWidth, t = root.clientHeight; if (w && t > 30 && (Math.abs(w - width) > 1 || Math.abs(t - HEIGHT) > 1)) { width = w; HEIGHT = t; draw(); } }).observe(root);
  // Another server changes the bars; the chosen range stays.
  function update(next) { series = next; totals = series.low.map((v, i) => v + series.high[i]); y.domain([0, Math.max(...totals, 1)]); if (width) draw(); }
  return { root, readout, set, update };
}

export function dayButtons(series, chart) {
  const end = series.start + series.width * series.low.length, days = [];
  for (let t = Math.floor(series.start / 86400) * 86400; t < end; t += 86400) days.push(t);
  const buttons = [["전체", null], ...days.map((t) => [day(t), [Math.max(t, series.start), Math.min(t + 86400, end)]])].map(([text, range]) =>
    h("button", { type: "button", cls: "chip", "aria-pressed": String(!range), onclick: () => chart.set(range, true) }, text));
  const custom = h("span", { cls: "chip custom", hidden: true });
  chart.root.addEventListener("range", (event) => buttons.forEach((b, i) => {
    const t = i ? days[i - 1] : null, r = event.detail;
    b.setAttribute("aria-pressed", String(i ? Boolean(r) && r[0] === Math.max(t, series.start) && r[1] === Math.min(t + 86400, end) : !r));
    const r0 = event.detail; custom.hidden = !r0 || buttons.some((x) => x.getAttribute("aria-pressed") === "true"); custom.textContent = r0 ? `${full(r0[0]).slice(0, 11)} – ${full(r0[1]).slice(0, 11)}` : "";
  }));
  return h("div", { cls: "row", role: "group", "aria-label": "기간" }, buttons, custom);
}
