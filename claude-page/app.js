{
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
  const POINTS = [1, 2, 4, 8, 16, 32, 64]; // per correct pick, by round
  const FEED_DOC = "feed/current";          // shared results Claude writes to

  // ---- Saved state (this browser only) ----
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem("pdc." + k)) ?? d; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem("pdc." + k, JSON.stringify(v)); } catch {} };

  let picks = load("picks", {});        // "r-m" -> player name
  let manual = load("manual", {});      // "r-m" -> real winner entered by hand
  let renames = load("renames", {});    // draw index -> name
  let pasted = load("pasted", null);    // feed parsed from pasted wikitext
  let shared = null;                    // feed from the shared database
  let feed = null;                      // whichever of the two is newer
  let mode = "predict";
  let dbState = "connecting";

  const norm = (s) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const key = (r, m) => r + "-" + m;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function pickFeed() {
    const valid = (f) => f && Array.isArray(f.draw) && Array.isArray(f.results);
    const a = valid(shared) ? shared : null, b = valid(pasted) ? pasted : null;
    feed = a && b ? ((a.fetchedAt || 0) >= (b.fetchedAt || 0) ? a : b) : a || b;
  }

  // ---- Bracket computation ----
  function buildIndex() {
    const idx = new Map();
    for (const r of (feed && feed.results) || []) {
      idx.set([norm(r.a), norm(r.b)].sort().join("|"), r);
    }
    return idx;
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
        const match = { r, m, id: key(r, m), sides, scores: [null, null], winner: null, live: false };

        if (sides[0].actual && sides[1].actual) {
          const res = idx.get([norm(sides[0].name), norm(sides[1].name)].sort().join("|"));
          if (res) {
            const flip = norm(res.a) !== norm(sides[0].name);
            match.scores = flip ? [res.sb, res.sa] : [res.sa, res.sb];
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
  function visibleRange() {
    const v = $("view").value;
    if (v === "all") return { start: 0, end: 64, fromRound: 0 };
    if (v === "finals") return { start: 0, end: 64, fromRound: 4 };
    return { start: +v * 16, end: +v * 16 + 16, fromRound: 0 };
  }

  function render() {
    pickFeed();
    const rounds = compute();
    const { start, end, fromRound } = visibleRange();
    const el = $("bracket");
    el.innerHTML = "";
    const slotH = 58;
    let colHeight = null;

    for (let r = fromRound; r < ROUNDS.length; r++) {
      const span = 1 << r;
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
    renderStatus();
  }

  function renderMatch(match) {
    const slot = document.createElement("div");
    slot.className = "slot";
    const card = document.createElement("div");
    card.className = "match" + (match.live ? " live" : "");
    if (match.live) card.insertAdjacentHTML("beforeend", `<span class="tag">LIVE</span>`);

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
        row.addEventListener("click", () => {
          if (row.querySelector("input")) return;
          clearTimeout(timer);
          timer = setTimeout(() => onPick(match, side), 230);
        });
        row.addEventListener("dblclick", (e) => { e.preventDefault(); clearTimeout(timer); startRename(row, side); });
      } else {
        row.addEventListener("click", () => onPick(match, side));
      }
      card.appendChild(row);
    });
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
      if (!side.actual) return toast("That player hasn't actually reached this match yet.");
      if (manual[match.id] === side.name) delete manual[match.id];
      else manual[match.id] = side.name;
      save("manual", manual);
    }
    render();
  }

  // Inline rename of a first-round slot.
  function startRename(row, side) {
    const nameEl = row.querySelector(".name");
    const input = document.createElement("input");
    input.className = "rename";
    input.value = side.name || "";
    input.placeholder = "Player name";
    nameEl.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (keep) => {
      if (done) return;
      done = true;
      if (keep) {
        const v = input.value.trim();
        if (v) renames[side.drawIndex] = v; else delete renames[side.drawIndex];
        save("renames", renames);
      }
      render();
    };
    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish(true);
      if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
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
    const champPick = f.pickValid ? f.pick : "—";
    $("scoreboard").innerHTML =
      `<span>Matches played: <b>${done}</b> / 127</span>` +
      `<span>Picks made: <b>${made}</b></span>` +
      `<span>Correct picks: <b>${right}</b> of ${decided} decided</span>` +
      `<span>Points: <b>${points}</b></span>` +
      `<span class="champ">Your champion: <b>${esc(champPick)}</b></span>`;
  }

  function renderStatus() {
    const parts = [];
    if (feed) {
      const named = feed.draw.filter(Boolean).length;
      const when = feed.fetchedAt ? new Date(feed.fetchedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "unknown time";
      parts.push(`Results ${feed === shared ? "from the shared feed" : "from your paste"} · as of ${when} · ${named} players in draw`);
    } else {
      parts.push("No draw loaded yet. Use “Paste update”, or double-click a name to fill it in.");
    }
    if (dbState === "live") parts.push("auto-updating");
    $("status").textContent = parts.join(" · ");
  }

  let toastTimer;
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 3500);
  }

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

  // Two-click confirm for destructive buttons.
  function confirmButton(btn, action) {
    const label = btn.textContent;
    let armed = null;
    btn.onclick = () => {
      if (armed) { clearTimeout(armed); armed = null; btn.textContent = label; btn.classList.remove("danger"); action(); return; }
      btn.textContent = "Click again to confirm";
      btn.classList.add("danger");
      armed = setTimeout(() => { armed = null; btn.textContent = label; btn.classList.remove("danger"); }, 3000);
    };
  }
  confirmButton($("clearPicks"), () => { picks = {}; save("picks", picks); render(); toast("Picks cleared."); });
  confirmButton($("clearManual"), () => { manual = {}; save("manual", manual); render(); toast("Entered results cleared."); });
  confirmButton($("clearNames"), () => { renames = {}; save("renames", renames); render(); toast("Renamed players reset."); });

  // Panels
  const openPanel = (id) => { document.querySelector(".menu").open = false; $(id).hidden = false; $(id).querySelector("textarea")?.focus(); };
  const closePanels = () => document.querySelectorAll(".overlay").forEach((o) => (o.hidden = true));
  document.querySelectorAll("[data-close]").forEach((b) => (b.onclick = closePanels));
  document.querySelectorAll(".overlay").forEach((o) => o.addEventListener("click", (e) => { if (e.target === o) closePanels(); }));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePanels(); });

  $("pasteBtn").onclick = () => openPanel("pastePanel");
  $("pasteApply").onclick = () => {
    const text = $("pasteText").value;
    const parsed = WikiBracket.parseTournament(text, DRAW_SIZE);
    if (!parsed.bracketCount) return ($("pasteMsg").textContent = "No bracket found in that text. Copy the whole Draw section's source.");
    pasted = { ...parsed, fetchedAt: Date.now() };
    save("pasted", pasted);
    $("pasteText").value = "";
    $("pasteMsg").textContent = "";
    closePanels();
    render();
    toast(`Loaded ${parsed.draw.filter(Boolean).length} players and ${parsed.results.length} matches.`);
  };

  $("shareBtn").onclick = () => { $("importText").value = ""; $("shareMsg").textContent = ""; openPanel("sharePanel"); };
  $("copyPicks").onclick = async () => {
    const text = JSON.stringify({ picks, manual, renames });
    try { await navigator.clipboard.writeText(text); $("shareMsg").textContent = "Copied. Send it to a friend to import."; }
    catch { $("importText").value = text; $("importText").select(); $("shareMsg").textContent = "Couldn't copy automatically. The text is selected below: copy it yourself."; }
  };
  $("importPicks").onclick = () => {
    try {
      const data = JSON.parse($("importText").value);
      if (!data || typeof data.picks !== "object") throw 0;
      picks = data.picks || {}; manual = data.manual || manual; renames = data.renames || renames;
      save("picks", picks); save("manual", manual); save("renames", renames);
      closePanels(); render(); toast("Picks imported.");
    } catch { $("shareMsg").textContent = "That isn't a valid picks export."; }
  };

  applyZoom();
  render();

  // ---- Shared feed from the database (written by Claude) ----
  (async () => {
    let db = null;
    try { db = await claude.use("db"); } catch {}
    if (!db) { dbState = "off"; renderStatus(); return; }
    db.doc(FEED_DOC).onSnapshot(
      (snap) => {
        dbState = "live";
        shared = snap.exists ? snap.data() : null;
        render();
      },
      () => { dbState = "off"; renderStatus(); }
    );
  })();
}
