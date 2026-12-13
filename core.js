// Shared by the home page and the bracket page: loads the draw and results from Wikipedia
// and works out the 128-player bracket.
(function (root) {
  "use strict";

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
  const PAGE = "2027 PDC World Darts Championship";
  const CACHE_KEY = "oche.feed";

  const norm = (s) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const pairKey = (a, b) => [norm(a), norm(b)].sort().join("|");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function cached() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY)); } catch { return null; }
  }

  async function fetchFeed() {
    const url = "https://en.wikipedia.org/w/api.php?action=parse&prop=wikitext&format=json&formatversion=2&origin=*&redirects=1&page=" +
      encodeURIComponent(PAGE);
    const res = await fetch(url, { cache: "no-store" });
    const json = await res.json();
    if (json.error) throw new Error(json.error.info || json.error.code);
    const feed = WikiBracket.parseTournament(json.parse.wikitext, DRAW_SIZE);
    if (!feed.bracketCount) throw new Error("No bracket on the page yet");
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(feed)); } catch {}
    return feed;
  }

  function seedOf(feed, name) {
    const v = (feed && feed.seeds && feed.seeds[name]) || "";
    return /^\d+$/.test(v) ? v : "";
  }

  // rounds[r][m] = { r, m, id, sides: [{name, actual}], scores, avgs, winner, live, detail }
  function compute(feed) {
    const idx = new Map();
    for (const r of (feed && feed.results) || []) idx.set(pairKey(r.a, r.b), r);
    const draw = [];
    for (let i = 0; i < DRAW_SIZE; i++) draw.push((feed && feed.draw[i]) || "");

    const rounds = [];
    for (let r = 0; r < ROUNDS.length; r++) {
      const list = [];
      for (let m = 0; m < DRAW_SIZE >> (r + 1); m++) {
        const sides = [0, 1].map((s) => {
          if (r === 0) return { name: draw[2 * m + s], actual: !!draw[2 * m + s] };
          const prev = rounds[r - 1][2 * m + s];
          return prev.winner ? { name: prev.winner, actual: true } : { name: "", actual: false };
        });
        const match = { r, m, id: r + "-" + m, sides, scores: [null, null], avgs: [null, null], winner: null, live: false, detail: null };
        if (sides[0].actual && sides[1].actual) {
          const res = idx.get(pairKey(sides[0].name, sides[1].name));
          if (res) {
            const flip = norm(res.a) !== norm(sides[0].name);
            match.scores = flip ? [res.sb, res.sa] : [res.sa, res.sb];
            match.avgs = flip ? [res.avgB ?? null, res.avgA ?? null] : [res.avgA ?? null, res.avgB ?? null];
            const need = Math.ceil(ROUNDS[r].bestOf / 2);
            const bolds = flip ? [res.boldB, res.boldA] : [res.boldA, res.boldB];
            if (match.scores[0] >= need) match.winner = sides[0].name;
            else if (match.scores[1] >= need) match.winner = sides[1].name;
            else if (match.scores[0] == null && match.scores[1] == null && bolds[0] !== bolds[1]) match.winner = bolds[0] ? sides[0].name : sides[1].name;
            else if ((match.scores[0] || 0) + (match.scores[1] || 0) > 0) match.live = true;
          }
        }
        list.push(match);
      }
      rounds.push(list);
    }
    return rounds;
  }

  function findMatch(rounds, a, b) {
    const k = pairKey(a, b);
    for (const list of rounds) for (const m of list) {
      if (m.sides[0].actual && m.sides[1].actual && pairKey(m.sides[0].name, m.sides[1].name) === k) return m;
    }
    return null;
  }

  // A player's three-dart averages in finished matches so far.
  function averages(rounds, name) {
    const out = [];
    for (const list of rounds) for (const m of list) {
      if (!m.winner) continue;
      const i = m.sides[0].name === name ? 0 : m.sides[1].name === name ? 1 : -1;
      if (i >= 0 && m.avgs[i] != null) out.push(m.avgs[i]);
    }
    return out;
  }

  // Who's favourite, and why, from real information only. In order:
  // form over the last 12 months (if `forms` has at least 3 matches with stats for both),
  // tournament averages if both have played, otherwise seeding. Returns { side, reason } or null.
  function favourite(feed, rounds, a, b, forms) {
    const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
    const fa = forms && forms[a], fb = forms && forms[b];
    if (fa && fb && fa.avg && fb.avg && fa.statMatches >= 3 && fb.statMatches >= 3 && Math.abs(fa.avg - fb.avg) >= 1) {
      const side = fa.avg > fb.avg ? 0 : 1;
      const [hi, lo] = side ? [fb.avg, fa.avg] : [fa.avg, fb.avg];
      return { side, reason: `Better form: ${hi.toFixed(2)} v ${lo.toFixed(2)} average over the last 12 months`, form: true };
    }
    const av = [averages(rounds, a), averages(rounds, b)];
    if (av[0].length && av[1].length) {
      const ma = mean(av[0]), mb = mean(av[1]);
      if (Math.abs(ma - mb) >= 0.5) {
        const side = ma > mb ? 0 : 1;
        return { side, reason: `Higher average this tournament (${(side ? mb : ma).toFixed(2)} v ${(side ? ma : mb).toFixed(2)})` };
      }
    }
    const sa = +seedOf(feed, a) || 0, sb = +seedOf(feed, b) || 0;
    if (sa && !sb) return { side: 0, reason: `Seed ${sa}` };
    if (sb && !sa) return { side: 1, reason: `Seed ${sb}` };
    if (sa && sb && sa !== sb) return sa < sb ? { side: 0, reason: `Higher seed (${sa} v ${sb})` } : { side: 1, reason: `Higher seed (${sb} v ${sa})` };
    return null;
  }

  root.Oche = { DRAW_SIZE, ROUNDS, norm, pairKey, esc, cached, fetchFeed, seedOf, compute, findMatch, averages, favourite };
})(this);
