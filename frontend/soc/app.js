import { $, h, api, explain, notice, show, shared } from "./ui.js";
import { showOverview } from "./overview.js";
import { showQueue } from "./queue.js";
import { showIncident, unsaved, forget } from "./incident.js";
import { showLogs } from "./logs.js";

let turn = 0;
async function route() {
  const [path, search] = location.hash.slice(1).split("?"), match = /^\/incident\/(\d+)$/.exec(path), number = match && Number(match[1]);
  const open = unsaved();
  if (open && open !== number && !confirm("저장하지 않은 답이 있습니다. 버리고 이동할까요?")) {
    history.replaceState(null, "", `#/incident/${open}`);
    return;
  }
  const mine = ++turn, current = () => mine === turn, params = new URLSearchParams(search || "");
  const page = match ? "" : path === "/queue" ? "queue" : path === "/logs" ? "logs" : "overview";
  notice("");
  document.querySelectorAll("dialog").forEach((d) => d.close());
  if (!match) { forget(); shared.from = location.hash; }
  document.body.dataset.page = match ? "incident" : page;
  for (const a of document.querySelectorAll("#menu a")) a.dataset.page === page ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
  try {
    shared.overview = await api("overview");
    if (!current()) return;
    $("source").replaceChildren(h("b", {}, "기록 재생"), h("span", {}, "실시간 아님"));
    $("source").title = shared.overview.source.name;
    if (match) await showIncident(number, current);
    else await { overview: showOverview, queue: showQueue, logs: showLogs }[page](params, current);
    if (current() && shared.last !== location.hash) scrollTo(0, 0);
    shared.last = location.hash;
  } catch (error) {
    if (!current()) return;
    notice(explain(error));
    show(h("p", { cls: "empty" }, h("a", { href: "#/" }, "관제 현황으로 돌아가기")));
  }
}
addEventListener("hashchange", route);
document.querySelector(".skip").addEventListener("click", (e) => { e.preventDefault(); $("main").focus(); });
addEventListener("beforeunload", (e) => { if (unsaved()) e.preventDefault(); });
route();
