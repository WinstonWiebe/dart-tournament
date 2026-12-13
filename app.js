// Bracket page: the full draw, and a stats page for each match at #match-ROUND-MATCH.
(function () {
  "use strict";
  const { ROUNDS, esc } = Oche;
  const $ = (id) => document.getElementById(id);
  let feed = Oche.cached();

  function render() {
    const rounds = Oche.compute(feed);
    renderBracket(rounds);
    renderRoute(rounds);
  }

  function renderBracket(rounds) {
    const el = $("bracket");
    el.innerHTML = "";
    const colHeight = 64 * 58;
    rounds.forEach((list, r) => {
      const col = document.createElement("div");
      col.className = "round" + (r === 0 ? " first" : "") + (r === ROUNDS.length - 1 ? " last" : "");
      col.innerHTML = `<div class="round-head">${ROUNDS[r].name}<small>Best of ${ROUNDS[r].bestOf} sets</small></div>`;
      const slots = document.createElement("div");
      slots.className = "slots" + (list.length === 1 ? " solo" : "");
      slots.style.height = colHeight + "px";
      slots.innerHTML = list.map(matchCard).join("");
      col.appendChild(slots);
      if (r === ROUNDS.length - 1 && list[0].winner) {
        col.insertAdjacentHTML("beforeend", `<div class="champion"><small>Champion</small>${esc(list[0].winner)}</div>`);
      }
      el.appendChild(col);
    });
  }

  function matchCard(match) {
    const row = (side, s) => {
      const cls = ["p"];
      if (!side.name) cls.push("empty");
      if (match.winner) cls.push(match.winner === side.name ? "won" : "lost");
      const seed = Oche.seedOf(feed, side.name);
      return `<div class="${cls.join(" ")}"><span class="seed">${esc(seed)}</span><span class="name">${esc(side.name || "TBD")}</span>` +
        `<span class="score">${esc(match.scores[s] ?? "")}</span></div>`;
    };
    const label = `${match.sides[0].name || "TBD"} v ${match.sides[1].name || "TBD"}`;
    return `<div class="slot"><a class="match${match.live ? " live" : ""}" href="#match-${match.id}" aria-label="${esc(label)}: match stats">` +
      `${match.live ? `<span class="tag">LIVE</span>` : ""}${row(match.sides[0], 0)}${row(match.sides[1], 1)}</a></div>`;
  }

  // ---- Live match detail from the site's Worker (Sportradar) ----
  const live = {};
  let liveTimer = null;
  async function loadLive(match) {
    const [A, B] = match.sides;
    if (!A.actual || !B.actual || location.protocol === "file:") return;
    const cur = live[match.id];
    if (cur && Date.now() - cur.at < (cur.live ? 25000 : 300000)) return;
    live[match.id] = { ...(cur || {}), at: Date.now() };
    try {
      const res = await fetch(`/api/match?a=${encodeURIComponent(A.name)}&b=${encodeURIComponent(B.name)}`);
      const data = await res.json();
      live[match.id] = { detail: data.found ? data.detail : null, live: !!data.live, at: Date.now(), error: data.error || (data.found ? null : "not_found") };
    } catch {
      live[match.id] = { detail: null, at: Date.now(), error: "unreachable" };
    }
    render();
  }

  // ---- Form over the last 12 months, for previews of matches not yet played ----
  const forms = {};
  async function loadForm(match) {
    const [A, B] = match.sides;
    if (!A.actual || !B.actual || match.winner || match.live || location.protocol === "file:") return;
    if (forms[match.id]) return;
    forms[match.id] = { state: "loading" };
    try {
      const res = await fetch(`/api/form?a=${encodeURIComponent(A.name)}&b=${encodeURIComponent(B.name)}`);
      const data = await res.json();
      forms[match.id] = data.found ? { state: "ok", data } : { state: "none" };
    } catch {
      forms[match.id] = { state: "none" };
    }
    render();
  }

  function renderRoute(rounds) {
    const m = location.hash.match(/^#match-(\d+)-(\d+)$/);
    const match = m && rounds[+m[1]] && rounds[+m[1]][+m[2]];
    document.body.classList.toggle("show-match", !!match);
    clearTimeout(liveTimer);
    if (!match) return;
    const lv = live[match.id];
    if (lv && lv.detail) match.detail = lv.detail;
    loadLive(match);
    loadForm(match);
    if (lv && lv.live) liveTimer = setTimeout(render, 30000);
    MatchPage.render($("matchView"), {
      match, rounds, ROUNDS,
      feedNote: !lv || lv.detail ? "" :
        lv.error === "not_found" ? "Leg and throw detail isn't available for this match yet." :
        lv.error ? "Leg and throw detail couldn't be loaded." : "",
      seedOf: (n) => Oche.seedOf(feed, n),
      form: forms[match.id],
    });
  }

  window.addEventListener("hashchange", () => {
    render();
    if (/^#match-/.test(location.hash)) { $("matchView").scrollTop = 0; window.scrollTo(0, 0); }
  });

  async function refresh() {
    try { feed = await Oche.fetchFeed(); render(); } catch {}
  }

  render();
  refresh();
  setInterval(refresh, 2 * 60 * 1000);
})();
