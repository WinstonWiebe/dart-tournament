// Match statistics page for the Oche bracket.
// Renders from what the bracket knows about a match. Free sources (Wikipedia) give the
// set score and each player's three-dart average. Set, leg and throw detail come from
// `match.detail` once a live data feed is connected, in this shape:
//   { sets: [ { legs: [ { winner: 0|1, first: 0|1,
//       visits: [ { p: 0|1, darts: ["T20","T20","20"], score: 140, left: 361 } ] } ] } ] }
(function (root) {
  "use strict";

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let selectedLeg = { key: null, set: 0, leg: 0 };

  // Stats derived from leg/visit detail, per player.
  function detailStats(detail) {
    const s = [0, 1].map(() => ({ legs: 0, sets: 0, n180: 0, n140: 0, n100: 0, hiCo: 0, points: 0, darts: 0 }));
    for (const set of detail.sets || []) {
      const legsWon = [0, 0];
      for (const leg of set.legs || []) {
        if (leg.winner === 0 || leg.winner === 1) { s[leg.winner].legs++; legsWon[leg.winner]++; }
        for (const v of leg.visits || []) {
          const p = s[v.p];
          if (!p) continue;
          const sc = v.score || 0;
          p.points += sc;
          p.darts += (v.darts && v.darts.length) || 3;
          if (sc === 180) p.n180++;
          else if (sc >= 140) p.n140++;
          else if (sc >= 100) p.n100++;
          if (v.left === 0 && sc > p.hiCo) p.hiCo = sc;
        }
      }
      if (legsWon[0] !== legsWon[1] && (set.legs || []).length) s[legsWon[0] > legsWon[1] ? 0 : 1].sets++;
    }
    for (const p of s) p.avg = p.darts ? (p.points / p.darts) * 3 : null;
    // Prefer the provider's own figures where it gives them.
    (detail.stats || []).forEach((x, i) => {
      if (!x) return;
      if (x.avg != null) s[i].avg = x.avg;
      if (x.n180 != null) s[i].n180 = x.n180;
      if (x.n140 != null) s[i].n140 = x.n140;
      if (x.n100 != null) s[i].n100 = x.n100;
      if (x.hiCo != null) s[i].hiCo = x.hiCo;
      if (x.coPct != null) s[i].coPct = x.coPct;
    });
    return s;
  }

  function statusOf(match, bestOf) {
    if (match.winner) return { text: "Final", cls: "final" };
    if (match.live) return { text: "Live", cls: "live" };
    if (!match.sides[0].actual || !match.sides[1].actual) return { text: "Waiting for players", cls: "" };
    return { text: "Not started", cls: "" };
  }

  // A player's earlier matches in this tournament.
  function roadTo(name, match, rounds) {
    const out = [];
    if (!name) return out;
    for (let r = 0; r < match.r; r++) {
      const m = rounds[r].find((x) => x.winner === name || (x.sides[0].name === name && x.sides[0].actual) || (x.sides[1].name === name && x.sides[1].actual));
      if (!m || !m.winner) continue;
      const me = m.sides[0].name === name ? 0 : 1;
      out.push({ r, opp: m.sides[1 - me].name, mine: m.scores[me], theirs: m.scores[1 - me], won: m.winner === name, avg: m.avgs[me] });
    }
    return out;
  }

  function render(el, ctx) {
    const { match, rounds, ROUNDS, seedOf } = ctx;
    const round = ROUNDS[match.r];
    const [A, B] = match.sides;
    const st = statusOf(match, round.bestOf);
    const detail = match.detail || null;
    const ds = detail ? detailStats(detail) : null;
    const nameOf = (s) => s.name || "TBD";
    const q = Math.floor((match.m << match.r) / 16) + 1;
    const where = match.r < 4 ? ` · ${["1st", "2nd", "3rd", "4th"][q - 1]} quarter` : "";

    // ---- Head-to-head scorecard
    const side = (s, i) => {
      const won = match.winner && match.winner === s.name;
      const lost = match.winner && !won;
      const seed = seedOf(s.name);
      return `<div class="mp ${won ? "won" : ""} ${lost ? "lost" : ""} ${i ? "right" : ""}">
        <div class="mp-seed">${seed ? "Seed " + esc(seed) : s.actual ? "Unseeded" : "&nbsp;"}</div>
        <div class="mp-name">${esc(nameOf(s))}</div>
        ${won ? `<div class="mp-flag">Winner</div>` : ""}
      </div>`;
    };
    const score = (v) => (v == null ? "–" : esc(v));

    // ---- Stats comparison rows: [label, a, b, higherIsBetter, needsFeed]
    const fmtAvg = (v) => (v == null ? null : v.toFixed(2));
    const rows = [
      ["Sets", match.scores[0], match.scores[1], true, false],
      ["Three-dart average", fmtAvg(match.avgs[0] ?? (ds && ds[0].avg)), fmtAvg(match.avgs[1] ?? (ds && ds[1].avg)), true, false],
      ["Legs won", ds && ds[0].legs, ds && ds[1].legs, true, true],
      ["180s", ds && ds[0].n180, ds && ds[1].n180, true, true],
      ["140+ visits", ds && ds[0].n140, ds && ds[1].n140, true, true],
      ["100+ visits", ds && ds[0].n100, ds && ds[1].n100, true, true],
      ["Highest checkout", ds && (ds[0].hiCo || "–"), ds && (ds[1].hiCo || "–"), true, true],
      ...(ds && (ds[0].coPct != null || ds[1].coPct != null) ? [["Checkout %", ds[0].coPct != null ? ds[0].coPct.toFixed(1) : null, ds[1].coPct != null ? ds[1].coPct.toFixed(1) : null, true, true]] : []),
    ];
    const statRow = ([label, a, b, , needsFeed]) => {
      const na = parseFloat(a), nb = parseFloat(b);
      const has = !isNaN(na) && !isNaN(nb);
      const tot = has ? na + nb : 0;
      const pa = has && tot > 0 ? (na / tot) * 100 : 50;
      const lead = has && na !== nb ? (na > nb ? 0 : 1) : -1;
      const empty = a == null && b == null;
      return `<div class="srow ${empty ? "empty" : ""}">
        <div class="sv ${lead === 0 ? "lead" : ""}">${a == null ? "—" : esc(a)}</div>
        <div class="sl">${esc(label)}${empty && needsFeed ? `<small>not available yet</small>` : ""}
          <div class="sbar"><span style="width:${pa}%"></span><span style="width:${100 - pa}%"></span></div>
        </div>
        <div class="sv ${lead === 1 ? "lead" : ""}">${b == null ? "—" : esc(b)}</div>
      </div>`;
    };

    // ---- Sets & legs
    const initials = (n) => (n || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 3).toUpperCase();
    let setsHtml;
    if (detail && (detail.sets || []).length) {
      setsHtml = detail.sets.map((set, si) => {
        let lw = [0, 0];
        (set.legs || []).forEach((l) => { if (l.winner === 0 || l.winner === 1) lw[l.winner]++; });
        if (set.score) lw = set.score;
        const legs = (set.legs || []).map((l, li) => {
          const darts = (l.visits || []).filter((v) => v.p === l.winner).reduce((n, v) => n + ((v.darts && v.darts.length) || 3), 0);
          const co = (l.visits || []).find((v) => v.left === 0);
          const on = selectedLeg.key === match.id && selectedLeg.set === si && selectedLeg.leg === li;
          return `<button class="leg ${l.winner === 0 ? "a" : l.winner === 1 ? "b" : ""} ${on ? "on" : ""}" data-set="${si}" data-leg="${li}" title="Show throws for set ${si + 1}, leg ${li + 1}">
            <span class="leg-n">Leg ${li + 1}</span>
            <span class="leg-w">${l.winner === 0 || l.winner === 1 ? esc(initials(match.sides[l.winner].name)) : "–"}</span>
            <span class="leg-d">${darts ? darts + " darts" : ""}${co ? " · " + co.score + " out" : ""}</span>
          </button>`;
        }).join("");
        return `<div class="set">
          <div class="set-h"><b>Set ${si + 1}</b><span>${lw[0]}–${lw[1]}</span></div>
          <div class="legs">${legs || `<span class="muted">No leg detail for this set.</span>`}</div>
        </div>`;
      }).join("");
    } else {
      setsHtml = `<div class="nofeed">
        <b>Set-by-set and leg-by-leg scores will appear here.</b>
        <p>They show up once the match starts.</p>
      </div>`;
    }

    // ---- Throw by throw
    let throwsHtml;
    const hasThrows = detail && (detail.sets || []).some((st) => (st.legs || []).some((l) => (l.visits || []).length));
    if (hasThrows) {
      if (selectedLeg.key !== match.id) selectedLeg = { key: match.id, set: 0, leg: 0 };
      const leg = (detail.sets[selectedLeg.set] || {}).legs?.[selectedLeg.leg];
      if (leg) {
        const vA = (leg.visits || []).filter((v) => v.p === 0);
        const vB = (leg.visits || []).filter((v) => v.p === 1);
        const n = Math.max(vA.length, vB.length);
        const cell = (v) => {
          if (!v) return `<td></td><td></td><td></td>`;
          const co = v.left === 0;
          const darts = (v.darts || []).map((d) => `<span class="dart ${/^T/.test(d) ? "t" : /^D|^BULL$/i.test(d) ? "d" : /^(0|MISS)$/i.test(d) ? "m" : ""}">${esc(d)}</span>`).join("");
          return `<td class="darts">${darts}</td><td class="vs ${v.score === 180 ? "max" : v.score >= 140 ? "hi" : ""} ${co ? "co" : ""}">${esc(v.score)}</td><td class="left">${co ? "Out" : esc(v.left)}</td>`;
        };
        let body = "";
        for (let i = 0; i < n; i++) body += `<tr><td class="vn">${(i + 1) * 3}</td>${cell(vA[i])}${cell(vB[i])}</tr>`;
        throwsHtml = `<p class="muted">Set ${selectedLeg.set + 1}, leg ${selectedLeg.leg + 1}${leg.first === 0 || leg.first === 1 ? ` · ${esc(nameOf(match.sides[leg.first]))} threw first` : ""}. Pick another leg above.</p>
          <div class="scroll"><table class="throws">
            <thead><tr><th>Darts</th><th colspan="3">${esc(nameOf(A))}</th><th colspan="3">${esc(nameOf(B))}</th></tr>
            <tr class="sub"><th></th><th>Throws</th><th>Score</th><th>Left</th><th>Throws</th><th>Score</th><th>Left</th></tr></thead>
            <tbody>${body}</tbody></table></div>`;
      } else throwsHtml = `<div class="nofeed"><b>Pick a leg above to see every throw.</b></div>`;
    } else {
      throwsHtml = `<div class="nofeed">
        <b>Every throw of every leg will appear here.</b>
        <p>For each visit: the three darts (like T20 · T20 · 20), the score and what's left.</p>
      </div>`;
    }

    // ---- Preview: form over the last 12 months in all events, and head-to-head
    const preview = !match.winner && !match.live && A.actual && B.actual && (match.scores[0] == null && match.scores[1] == null);
    let formHtml = "";
    if (preview) {
      const f = ctx.form;
      if (!f || f.state === "loading") formHtml = `<p class="muted">Loading form…</p>`;
      else if (f.state !== "ok") formHtml = `<div class="nofeed"><b>Form isn't available for these players.</b></div>`;
      else {
        const [fa, fb] = f.data.players;
        const pct = (x) => (x && x.played ? Math.round((x.won / x.played) * 100) : null);
        const fx = (v, d = 1) => (v == null ? null : (+v).toFixed(d));
        const frows = [
          ["Three-dart average", fx(fa.avg, 2), fx(fb.avg, 2), true, false],
          ["Matches won", pct(fa) == null ? null : pct(fa) + "%", pct(fb) == null ? null : pct(fb) + "%", true, false],
          ["180s per match", fx(fa.n180PerMatch), fx(fb.n180PerMatch), true, false],
          ["Checkout %", fx(fa.coPct), fx(fb.coPct), true, false],
          ["Highest checkout", fa.hiCo, fb.hiCo, true, false],
        ];
        const month = (d) => (d ? new Date(d).toLocaleDateString([], { month: "short", year: "numeric" }) : "");
        const day = (d) => (d ? new Date(d).toLocaleDateString([], { day: "numeric", month: "short" }) : "");
        const sample = (x, s) => `${esc(nameOf(s))}: ${x.played ? `${x.won} of ${x.played} matches won since ${esc(month(x.since))}` : "no matches in the last 12 months"}`;
        const recent = (x) => x.recent.length ? `<ol class="formlist">${x.recent.map((r) => `<li>
            <span class="wl ${r.won ? "w" : r.won === false ? "l" : ""}">${r.won ? "W" : r.won === false ? "L" : "–"}</span>
            <span class="fo">${esc(r.opponent)}<small>${esc(r.event.replace(/^PDC\s+/, ""))} · ${esc(day(r.date))}</small></span>
            <span class="fs">${r.score ? esc(r.score[0]) + "–" + esc(r.score[1]) : ""}</span></li>`).join("")}</ol>`
          : `<p class="muted">No recent matches.</p>`;
        const h = f.data.h2h;
        const h2h = !h ? "" : `<h3 class="sub-h">Head to head</h3>` + (h.played
          ? `<p class="h2h-sum"><b>${esc(nameOf(A))} ${h.wins[0]}</b> – <b>${h.wins[1]} ${esc(nameOf(B))}</b> <span class="muted">in ${h.played} meeting${h.played === 1 ? "" : "s"}</span></p>
             <ol class="formlist">${h.last.map((m) => `<li><span class="wl ${m.winner === 0 ? "w" : m.winner === 1 ? "l" : ""}">${m.winner === 0 ? esc(initials(A.name)) : m.winner === 1 ? esc(initials(B.name)) : "–"}</span>
               <span class="fo">${esc(m.event.replace(/^PDC\s+/, ""))}<small>${esc(day(m.date))} ${m.date ? new Date(m.date).getFullYear() : ""}</small></span>
               <span class="fs">${esc(m.score[0] ?? "")}–${esc(m.score[1] ?? "")}</span></li>`).join("")}</ol>`
          : `<p class="muted">They haven't met in Sportradar's records.</p>`);
        formHtml = `<div class="stats-head"><span>${esc(nameOf(A))}</span><span>${esc(nameOf(B))}</span></div>
          ${frows.map(statRow).join("")}
          <p class="muted feednote">${sample(fa, A)}. ${sample(fb, B)}. Covers PDC events Sportradar tracks, over the last 12 months.</p>
          <div class="roads">
            <div><h3>${esc(nameOf(A))}: last 5</h3>${recent(fa)}</div>
            <div><h3>${esc(nameOf(B))}: last 5</h3>${recent(fb)}</div>
          </div>
          ${h2h}`;
      }
    }

    // ---- Road to this match
    const road = (s) => {
      const list = roadTo(s.actual ? s.name : "", match, rounds);
      if (!list.length) return `<p class="muted">${match.r === 0 ? "First match of the tournament." : "No earlier results yet."}</p>`;
      return `<ol class="road">${list.map((x) => `<li><span class="rr">${esc(ROUNDS[x.r].name)}</span>
        <span class="ro">${x.won ? "Beat" : "Lost to"} ${esc(x.opp)}</span>
        <span class="rs">${esc(x.mine ?? "")}–${esc(x.theirs ?? "")}</span>
        <span class="ra">${x.avg != null ? "avg " + x.avg.toFixed(2) : ""}</span></li>`).join("")}</ol>`;
    };

    el.innerHTML = `
      <div class="mv-top">
        <a class="back" href="#">← Back to the bracket</a>
        <span class="mv-meta">${esc(round.name)} · Best of ${round.bestOf} sets${where}</span>
      </div>
      <section class="card scorecard">
        <div class="status ${st.cls}">${esc(st.text)}</div>
        <div class="sc-grid">
          ${side(A, 0)}
          ${match.scores[0] == null && match.scores[1] == null
            ? `<div class="sc-score vs">v</div>`
            : `<div class="sc-score"><span class="${match.winner === A.name && A.name ? "w" : ""}">${score(match.scores[0])}</span><i>–</i><span class="${match.winner === B.name && B.name ? "w" : ""}">${score(match.scores[1])}</span><small>sets</small></div>`}
          ${side(B, 1)}
        </div>
      </section>

      ${preview ? `<section class="card">
        <h2>Form this season</h2>
        ${formHtml}
      </section>
      <section class="card">
        <h2>Match stats</h2>
        <div class="nofeed"><b>Live stats, every leg and every throw appear here once the match starts.</b></div>
      </section>` : `<section class="card">
        <h2>Match stats</h2>
        <div class="stats-head"><span>${esc(nameOf(A))}</span><span>${esc(nameOf(B))}</span></div>
        ${rows.map(statRow).join("")}
      </section>

      <section class="card">
        <h2>Sets and legs</h2>
        ${ctx.feedNote ? `<p class="muted feednote">${esc(ctx.feedNote)}</p>` : ""}
        <div class="sets">${setsHtml}</div>
      </section>

      <section class="card">
        <h2>Throw by throw</h2>
        ${throwsHtml}
      </section>`}

      <section class="card">
        <h2>Road to this match</h2>
        <div class="roads">
          <div><h3>${esc(nameOf(A))}</h3>${road(A)}</div>
          <div><h3>${esc(nameOf(B))}</h3>${road(B)}</div>
        </div>
      </section>`;

    el.querySelectorAll(".leg[data-set]").forEach((b) => (b.onclick = () => {
      selectedLeg = { key: match.id, set: +b.dataset.set, leg: +b.dataset.leg };
      render(el, ctx);
    }));
  }

  root.MatchPage = { render, detailStats };
})(this);
