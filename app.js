(function () {
  "use strict";

  // ---- Tournament format (128 players, 7 rounds) ----
  const DRAW_SIZE = 128;
  const ROUNDS = [
    { name: "Round 1", bestOf: 5 },
    { name: "Round 2", bestOf: 5 },
    { name: "Round 3", bestOf: 7 },
    { name: "Round 4", bestOf: 7 },
    { name: "Quarter-finals", bestOf: 9 },
    { name: "Semi-finals", bestOf: 11 },
    { name: "Final", bestOf: 13 },
  ];
  const DEFAULT_PAGE = "2027 PDC World Darts Championship";
  const REFRESH_MS = 2 * 60 * 1000;
  const POINTS = [1, 2, 4, 8, 16, 32, 64]; // per correct pick, by round

  // ---- Saved state ----
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem("pdc." + k)) ?? d; } catch { return d; } };
  const save = (k, v) => localStorage.setItem("pdc." + k, JSON.stringify(v));

  let picks = load("picks", {});        // "r-m" -> player name
  let manual = load("manual", {});      // "r-m" -> player name (real winner, entered by hand)
  let renames = load("renames", {});    // draw index -> name
  let page = load("page", DEFAULT_PAGE);
  let feed = load("feed", null);        // last good parse: {draw, results, seeds, fetchedAt}
  let mode = "predict";
  let lastError = null;

  const norm = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const key = (r, m) => r + "-" + m;

  // ---- Fetching ----
  async function refresh() {
    const url = "https://en.wikipedia.org/w/api.php?action=parse&prop=wikitext&format=json&formatversion=2&origin=*&redirects=1&page=" +
      encodeURIComponent(page);
    setStatus("Updating…");
    try {
      const res = await fetch(url, { cache: "no-store" });
      const json = await res.json();
      if (json.error) throw new Error(json.error.info || json.error.code);
      const parsed = WikiBracket.parseTournament(json.parse.wikitext, DRAW_SIZE);
      if (!parsed.bracketCount) throw new Error("No bracket found on that page yet");
      feed = { ...parsed, fetchedAt: Date.now(), page };
      save("feed", feed);
      lastError = null;
    } catch (e) {
      lastError = e.message || String(e);
    }
    render();
  }

  // ---- Bracket computation ----
  function buildIndex() {
    const idx = new Map();
    for (const r of (feed && feed.results) || []) {
      const k = [norm(r.a), norm(r.b)].sort().join("|");
      idx.set(k, r);
    }
    return idx;
  }

  // Detail is stored for the feed's player order; swap it to the bracket's order.
  function flipDetail(d) {
    const f = (x) => (x === 0 ? 1 : x === 1 ? 0 : x);
    return { ...d, sets: (d.sets || []).map((set) => ({ ...set, legs: (set.legs || []).map((l) => ({
      ...l, winner: f(l.winner), first: f(l.first), visits: (l.visits || []).map((v) => ({ ...v, p: f(v.p) })) })) })) };
  }

  function compute() {
    const idx = buildIndex();
    const draw = [];
    for (let i = 0; i < DRAW_SIZE; i++) draw.push(renames[i] ?? (feed && feed.draw[i]) ?? "");

    const rounds = [];
    for (let r = 0; r < ROUNDS.length; r++) {
      const n = DRAW_SIZE >> (r + 1);
      const list = [];
      for (let m = 0; m < n; m++) {
        const sides = [0, 1].map((s) => {
          if (r === 0) return { name: draw[2 * m + s], actual: !!draw[2 * m + s], drawIndex: 2 * m + s };
          const prev = rounds[r - 1][2 * m + s];
          if (prev.winner) return { name: prev.winner, actual: true };
          if (prev.pickValid) return { name: prev.pick, actual: false };
          return { name: "", actual: false };
        });
        const match = { r, m, id: key(r, m), sides, scores: [null, null], avgs: [null, null], winner: null, live: false, detail: null };

        // Real result: from the feed, or entered by hand.
        if (sides[0].actual && sides[1].actual) {
          const res = idx.get([norm(sides[0].name), norm(sides[1].name)].sort().join("|"));
          if (res) {
            const flip = norm(res.a) !== norm(sides[0].name);
            match.scores = flip ? [res.sb, res.sa] : [res.sa, res.sb];
            match.avgs = flip ? [res.avgB ?? null, res.avgA ?? null] : [res.avgA ?? null, res.avgB ?? null];
            // Set/leg/throw detail from a live data feed, when one is connected (see match.js).
            const det = feed && feed.details && feed.details[[norm(sides[0].name), norm(sides[1].name)].sort().join("|")];
            if (det) match.detail = flip ? flipDetail(det) : det;
            const bolds = flip ? [res.boldB, res.boldA] : [res.boldA, res.boldB];
            const need = Math.ceil(ROUNDS[r].bestOf / 2);
            if (match.scores[0] >= need) match.winner = sides[0].name;
            else if (match.scores[1] >= need) match.winner = sides[1].name;
            else if (match.scores[0] == null && match.scores[1] == null && bolds[0] !== bolds[1]) {
              match.winner = bolds[0] ? sides[0].name : sides[1].name;
            } else if ((match.scores[0] || 0) + (match.scores[1] || 0) > 0) match.live = true;
          }
          const mw = manual[match.id];
          if (!match.winner && mw && (mw === sides[0].name || mw === sides[1].name)) match.winner = mw;
        }

        const pick = picks[match.id];
        match.pick = pick;
        match.pickValid = !!pick && sides.some((s) => s.name && s.name === pick);
        list.push(match);
      }
      rounds.push(list);
    }
    return rounds;
  }

  // ---- Rendering ----
  const $ = (id) => document.getElementById(id);

  function visibleRange() {
    const v = $("view").value;
    if (v === "all") return { start: 0, end: 64, fromRound: 0 };
    if (v === "finals") return { start: 0, end: 64, fromRound: 4 };
    const q = +v;
    return { start: q * 16, end: q * 16 + 16, fromRound: 0 };
  }

  function render() {
    const rounds = compute();
    const { start, end, fromRound } = visibleRange();
    const el = $("bracket");
    el.innerHTML = "";
    const slotH = 58;
    let colHeight = null;

    for (let r = fromRound; r < ROUNDS.length; r++) {
      const span = 1 << r; // R1 matches covered by one match in this round
      const ms = rounds[r].filter((x) => x.m * span < end && (x.m + 1) * span > start);
      if (colHeight == null) colHeight = Math.max(ms.length, 1) * slotH;

      const col = document.createElement("div");
      col.className = "round" + (r === fromRound ? " first" : "") + (r === ROUNDS.length - 1 ? " last" : "");
      col.innerHTML = `<div class="round-head">${ROUNDS[r].name}<small>Best of ${ROUNDS[r].bestOf} sets</small></div>`;
      const slots = document.createElement("div");
      slots.className = "slots" + (ms.length === 1 ? " solo" : "");
      slots.style.height = colHeight + "px";
      for (const match of ms) slots.appendChild(renderMatch(match));
      col.appendChild(slots);
      if (r === ROUNDS.length - 1) {
        const f = rounds[r][0];
        const champ = f.winner || (f.pickValid ? f.pick + " (your pick)" : "");
        if (champ) col.insertAdjacentHTML("beforeend", `<div class="champion">${esc(champ)}</div>`);
      }
      el.appendChild(col);
    }
    renderScoreboard(rounds);
    renderStatus(rounds);
    renderRoute(rounds);
  }

  // ---- Live match detail from the site's Worker (Sportradar) ----
  const live = {};            // match id -> { detail, live, at, error }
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

  // ---- Match page (#match-R-M) ----
  function renderRoute(rounds) {
    const m = location.hash.match(/^#match-(\d+)-(\d+)$/);
    const match = m && rounds[+m[1]] && rounds[+m[1]][+m[2]];
    document.body.classList.toggle("show-match", !!match);
    clearTimeout(liveTimer);
    if (!match) return;
    const lv = live[match.id];
    if (lv && lv.detail) match.detail = lv.detail;
    loadLive(match);
    if (lv && lv.live) liveTimer = setTimeout(() => render(), 30000);
    MatchPage.render($("matchView"), {
      match, rounds, ROUNDS,
      feedNote: !lv ? "" : lv.detail ? "Sets, legs and throws from Sportradar." :
        lv.error === "not_configured" ? "Live match data isn't switched on yet." :
        lv.error === "not_found" ? "Sportradar doesn't have this match yet." :
        lv.error ? "Couldn't reach live match data." : "",
      seedOf: (n) => { const v = (feed && feed.seeds && feed.seeds[n]) || ""; return /^\d+$/.test(v) ? v : ""; },
      pickFor: (x) => (x.pickValid ? x.pick : null),
      onPick: (x, side) => { if (!side.name) return; if (picks[x.id] === side.name) delete picks[x.id]; else picks[x.id] = side.name; save("picks", picks); render(); },
    });
  }
  let lastHash = location.hash;
  window.addEventListener("hashchange", () => {
    const wasMatch = /^#match-/.test(lastHash), isMatch = /^#match-/.test(location.hash);
    lastHash = location.hash;
    render();
    if (isMatch && !wasMatch) $("matchView").scrollTop = 0;
    if (isMatch) window.scrollTo(0, 0);
  });

  function renderMatch(match) {
    const slot = document.createElement("div");
    slot.className = "slot";
    const card = document.createElement("div");
    card.className = "match" + (match.live ? " live" : "");
    if (match.live) card.insertAdjacentHTML("beforeend", `<span class="tag">LIVE</span>`);

    const rowsEl = document.createElement("div");
    rowsEl.className = "rows";
    match.sides.forEach((side, s) => {
      const row = document.createElement("div");
      const cls = ["p"];
      if (!side.name) cls.push("empty");
      if (side.name && !side.actual) cls.push("predicted");
      if (match.winner) cls.push(match.winner === side.name ? "won" : "lost");
      if (match.pickValid && match.pick === side.name) {
        cls.push("picked");
        if (match.winner) cls.push(match.winner === side.name ? "right" : "wrong");
      }
      row.className = cls.join(" ");
      const rawSeed = (feed && feed.seeds && feed.seeds[side.name]) || "";
      const seed = /^\d+$/.test(rawSeed) ? rawSeed : ""; // numbered seeds only
      const score = match.scores[s] ?? "";
      row.innerHTML = `<span class="seed">${esc(seed)}</span><span class="name">${esc(side.name || "TBD")}</span>` +
        `<span class="mark"></span><span class="score">${esc(String(score))}</span>`;
      row.title = side.name ? (mode === "predict" ? "Pick " + side.name + " to win" : "Mark " + side.name + " as the winner") : "";
      if (match.r === 0) {
        // Wait briefly so a double-click (rename) can cancel the pick.
        let timer = null;
        row.addEventListener("click", () => { clearTimeout(timer); timer = setTimeout(() => onPick(match, side), 230); });
        row.addEventListener("dblclick", () => { clearTimeout(timer); onRename(side.drawIndex, side.name); });
      } else {
        row.addEventListener("click", () => onPick(match, side));
      }
      rowsEl.appendChild(row);
    });
    card.appendChild(rowsEl);
    const open = document.createElement("a");
    open.className = "open";
    open.href = "#match-" + match.id;
    open.title = "Match stats";
    open.setAttribute("aria-label", "Match stats: " + (match.sides[0].name || "TBD") + " v " + (match.sides[1].name || "TBD"));
    open.textContent = "›";
    card.appendChild(open);
    slot.appendChild(card);
    return slot;
  }

  function onPick(match, side) {
    if (!side.name) return;
    if (mode === "predict") {
      if (picks[match.id] === side.name) delete picks[match.id];
      else picks[match.id] = side.name;
      save("picks", picks);
    } else {
      if (!side.actual) return alert("That player hasn't actually reached this match yet.");
      if (manual[match.id] === side.name) delete manual[match.id];
      else manual[match.id] = side.name;
      save("manual", manual);
    }
    render();
  }

  function onRename(i, current) {
    const name = prompt("Player name for this slot (leave empty to reset):", current || "");
    if (name === null) return;
    if (name.trim()) renames[i] = name.trim(); else delete renames[i];
    save("renames", renames);
    render();
  }

  function renderScoreboard(rounds) {
    let right = 0, decided = 0, points = 0, made = 0;
    for (const list of rounds) for (const m of list) {
      if (m.pick) made++;
      if (m.pickValid && m.winner) {
        decided++;
        if (m.pick === m.winner) { right++; points += POINTS[m.r]; }
      }
    }
    const done = rounds.reduce((n, l) => n + l.filter((m) => m.winner).length, 0);
    const f = rounds[ROUNDS.length - 1][0];
    const champPick = f.pickValid ? f.pick : picks[f.id] || "—";
    $("scoreboard").innerHTML =
      `<span>Matches played: <b>${done}</b> / 127</span>` +
      `<span>Picks made: <b>${made}</b></span>` +
      `<span>Correct picks: <b>${right}</b> of ${decided} decided</span>` +
      `<span>Points: <b>${points}</b></span>` +
      `<span class="champ">Your champion: <b>${esc(champPick)}</b></span>`;
  }

  function renderStatus() {
    const st = $("status");
    const parts = [];
    if (feed && feed.fetchedAt) {
      const named = feed.draw.filter(Boolean).length;
      parts.push(`Source: Wikipedia “${feed.page}” · updated ${new Date(feed.fetchedAt).toLocaleTimeString()} · ${named} players in draw`);
    }
    if (lastError) parts.push("Couldn't update: " + lastError);
    if (!feed) parts.push("No draw loaded yet. Double-click names to fill them in yourself.");
    st.textContent = parts.join(" — ");
    st.classList.toggle("err", !!lastError);
  }

  function setStatus(t) { $("status").textContent = t; $("status").classList.remove("err"); }
  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

  // ---- Controls ----
  function setMode(m) {
    mode = m;
    $("modePredict").classList.toggle("on", m === "predict");
    $("modeResult").classList.toggle("on", m === "result");
    document.body.classList.toggle("result-mode", m === "result");
    render();
  }
  $("modePredict").onclick = () => setMode("predict");
  $("modeResult").onclick = () => setMode("result");
  $("view").value = load("view", "all");
  $("view").onchange = () => { save("view", $("view").value); render(); };
  $("zoom").value = load("zoom", 1);
  const applyZoom = () => { $("bracket").style.zoom = $("zoom").value; save("zoom", +$("zoom").value); };
  $("zoom").oninput = applyZoom;
  $("refresh").onclick = refresh;
  $("page").value = page;
  $("savePage").onclick = () => { page = $("page").value.trim() || DEFAULT_PAGE; save("page", page); refresh(); };
  $("clearPicks").onclick = () => { if (confirm("Clear all your picks?")) { picks = {}; save("picks", picks); render(); } };
  $("clearManual").onclick = () => { if (confirm("Clear results you entered by hand?")) { manual = {}; save("manual", manual); render(); } };
  $("clearNames").onclick = () => { if (confirm("Undo all renamed players?")) { renames = {}; save("renames", renames); render(); } };
  $("exportBtn").onclick = () => {
    const blob = new Blob([JSON.stringify({ picks, manual, renames }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "darts-picks.json";
    a.click();
  };
  $("importFile").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      picks = data.picks || {}; manual = data.manual || manual; renames = data.renames || renames;
      save("picks", picks); save("manual", manual); save("renames", renames);
      render();
    } catch { alert("That file isn't a valid picks export."); }
    e.target.value = "";
  };

  applyZoom();
  render();
  refresh();
  setInterval(refresh, REFRESH_MS);
})();
