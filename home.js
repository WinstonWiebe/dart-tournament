// Home page: live matches, what's up next and who's favourite, latest results and the best averages.
// Schedule and live scores come from the site's Worker (Sportradar); the draw, seeds and averages from Wikipedia.
(function () {
  "use strict";
  // Old links to match pages pointed at the home page.
  if (/^#match-\d+-\d+$/.test(location.hash)) { location.replace("bracket.html" + location.hash); return; }
  const { ROUNDS, esc } = Oche;
  const $ = (id) => document.getElementById(id);
  let feed = Oche.cached();
  let sched = null;
  let forms = {};

  // Sportradar and Wikipedia spell some names differently; match on letters only.
  function wikiName(name) {
    const n = Oche.norm(name);
    return ((feed && feed.draw) || []).find((d) => Oche.norm(d) === n) || name;
  }

  const dayKey = (d) => d.toLocaleDateString([], { year: "numeric", month: "2-digit", day: "2-digit" });
  function dayLabel(d) {
    const today = new Date(), tom = new Date(); tom.setDate(today.getDate() + 1);
    if (dayKey(d) === dayKey(today)) return "Today";
    if (dayKey(d) === dayKey(tom)) return "Tomorrow";
    return d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  }
  const timeOf = (d) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  function link(rounds, a, b) {
    const m = Oche.findMatch(rounds, wikiName(a), wikiName(b));
    return m ? { href: `bracket.html#match-${m.id}`, round: ROUNDS[m.r].name } : { href: "bracket.html", round: "" };
  }

  function player(name, i, fav, extra = "") {
    const w = wikiName(name);
    const seed = Oche.seedOf(feed, w);
    return `<div class="hp ${fav && fav.side === i ? "fav" : ""}">
      <span class="hp-seed">${seed ? esc(seed) : ""}</span>
      <span class="hp-name">${esc(w || "TBD")}</span>
      ${fav && fav.side === i ? `<span class="badge">Favourite</span>` : ""}
      ${extra}
    </div>`;
  }

  function renderLive(rounds) {
    const list = (sched && sched.live) || [];
    $("liveSec").hidden = !list.length;
    $("live").innerHTML = list.map((m) => {
      const l = link(rounds, m.players[0], m.players[1]);
      const score = (i) => `<span class="hs">${esc(m.sets[i] ?? 0)}</span>${m.legs ? `<span class="hl">${esc(m.legs[i])}</span>` : ""}`;
      return `<a class="hcard live" href="${l.href}">
        <div class="hmeta"><span class="tag">LIVE</span><span>${esc(l.round)}</span><span class="hcols">Sets${m.legs ? " · Legs" : ""}</span></div>
        ${player(m.players[0], 0, null, `<span class="hscore">${score(0)}</span>`)}
        ${player(m.players[1], 1, null, `<span class="hscore">${score(1)}</span>`)}
      </a>`;
    }).join("");
  }

  function renderUpcoming(rounds) {
    let items;
    if (sched && sched.upcoming) {
      items = sched.upcoming.map((m) => ({ a: m.players[0], b: m.players[1], start: m.start ? new Date(m.start) : null }));
    } else {
      // No schedule available: the next matches in the bracket whose players are known.
      items = [];
      for (const list of rounds) for (const m of list) {
        if (m.sides[0].actual && m.sides[1].actual && !m.winner && !m.live) items.push({ a: m.sides[0].name, b: m.sides[1].name, start: null });
      }
      items = items.slice(0, 12);
    }
    if (!items.length) { $("upcoming").innerHTML = `<p class="muted">No upcoming matches scheduled.</p>`; return; }

    let html = "", lastDay = null;
    for (const it of items) {
      if (it.start) {
        const k = dayKey(it.start);
        if (k !== lastDay) { html += `<h3 class="hday">${esc(dayLabel(it.start))}</h3>`; lastDay = k; }
      }
      const l = link(rounds, it.a, it.b);
      const fav = Oche.favourite(feed, rounds, wikiName(it.a), wikiName(it.b), forms);
      html += `<a class="hcard" href="${l.href}">
        <div class="hmeta"><span class="htime">${it.start ? esc(timeOf(it.start)) : ""}</span><span>${esc(l.round)}</span></div>
        ${player(it.a, 0, fav)}
        ${player(it.b, 1, fav)}
        <div class="hwhy">${fav ? esc(fav.reason) : "No clear favourite"}</div>
      </a>`;
    }
    $("upcoming").innerHTML = html;
  }

  function renderRecent(rounds) {
    let items;
    if (sched && sched.recent) {
      items = sched.recent.map((m) => ({ a: m.players[0], b: m.players[1], sets: m.sets, winner: m.winner }));
    } else {
      items = [];
      for (let r = rounds.length - 1; r >= 0; r--) for (const m of rounds[r]) {
        if (m.winner) items.push({ a: m.sides[0].name, b: m.sides[1].name, sets: m.scores, winner: m.winner === m.sides[0].name ? 0 : 1 });
      }
      items = items.slice(0, 8);
    }
    $("recent").innerHTML = items.length ? items.map((it) => {
      const l = link(rounds, it.a, it.b);
      const row = (name, i) => `<div class="hp ${it.winner === i ? "won" : it.winner != null ? "lost" : ""}">
        <span class="hp-name">${esc(wikiName(name))}</span><span class="hscore"><span class="hs">${esc(it.sets[i] ?? "")}</span></span></div>`;
      return `<a class="hcard" href="${l.href}"><div class="hmeta"><span>${esc(l.round)}</span></div>${row(it.a, 0)}${row(it.b, 1)}</a>`;
    }).join("") : `<p class="muted">No results yet.</p>`;
  }

  function renderAverages(rounds) {
    const rows = [];
    for (const list of rounds) for (const m of list) {
      if (!m.winner) continue;
      m.sides.forEach((s, i) => { if (m.avgs[i] != null) rows.push({ name: s.name, avg: m.avgs[i], opp: m.sides[1 - i].name, won: m.winner === s.name, id: m.id }); });
    }
    rows.sort((x, y) => y.avg - x.avg);
    const top = rows.slice(0, 8), max = top.length ? top[0].avg : 1;
    $("averages").innerHTML = top.length ? top.map((r) => `<li><a href="bracket.html#match-${r.id}">
        <span class="an">${esc(r.name)}<small>${r.won ? "beat" : "lost to"} ${esc(r.opp)}</small></span>
        <span class="av">${r.avg.toFixed(2)}</span>
        <span class="abar"><span style="width:${Math.max(8, ((r.avg - 70) / (max - 70)) * 100)}%"></span></span>
      </a></li>`).join("") : `<li class="muted">No averages yet.</li>`;
  }

  function render() {
    const rounds = Oche.compute(feed);
    renderLive(rounds);
    renderUpcoming(rounds);
    renderRecent(rounds);
    renderAverages(rounds);
  }

  async function loadSchedule() {
    if (location.protocol === "file:") return;
    try {
      const res = await fetch("/api/schedule", { cache: "no-store" });
      const data = await res.json();
      if (data && Array.isArray(data.upcoming)) { sched = data; render(); loadForms(); }
    } catch {}
  }
  // Recent form for everyone in the upcoming matches; the Worker fetches a few players per call.
  let formTimer = null;
  async function loadForms(tries = 0) {
    clearTimeout(formTimer);
    const names = [...new Set((sched.upcoming || []).flatMap((m) => m.players))].filter((n) => !(n in forms));
    if (!names.length) return;
    try {
      const res = await fetch("/api/forms?p=" + encodeURIComponent(names.join("|")));
      const data = await res.json();
      for (const [n, f] of Object.entries(data.forms || {})) forms[wikiName(n)] = f;
      render();
      if ((data.pending || []).length && tries < 8) formTimer = setTimeout(() => loadForms(tries + 1), 1500);
    } catch {}
  }

  async function loadFeed() {
    try { feed = await Oche.fetchFeed(); render(); } catch {}
  }

  render();
  loadFeed();
  loadSchedule();
  setInterval(loadSchedule, 60 * 1000);
  setInterval(loadFeed, 2 * 60 * 1000);
})();
