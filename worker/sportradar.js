// Maps Sportradar Darts API v2 data to the shape match.js renders.
// Checked against a real timeline: events are "dart" (one per dart), "score_change"
// (both players' remaining score after a visit), "period_score" (after each leg: the set
// number and the leg score within that set) and "leg_score_change".

// Turn a timeline into { sets: [ { score, legs: [ { winner, first, visits } ] } ] }.
// `side(q)` maps "home"/"away" to 0/1 in the order the site asked for.
export function buildDetail(timeline, status, side) {
  const sets = [];
  for (const p of status.period_scores || []) {
    const i = (p.number || sets.length + 1) - 1;
    const h = p.home_score ?? 0, w = p.away_score ?? 0;
    sets[i] = { legs: [], score: side("home") === 0 ? [h, w] : [w, h] };
  }
  const events = (timeline && timeline.timeline) || [];
  let leg = null, visit = null;
  let done = [];                // finished legs waiting for their period_score
  const left = [501, 501];
  const startLeg = () => {
    leg = { winner: null, first: null, visits: [] };
    left[0] = left[1] = 501;
    visit = null;
  };
  const endLeg = (winner) => {
    if (!leg) return;
    if (winner != null && leg.winner == null) leg.winner = winner;
    done.push(leg);
    leg = null;
    visit = null;
  };

  for (const ev of events) {
    const type = ev.type;
    if (type === "dart") {
      const p = side(ev.competitor);
      if (p == null) continue;
      if (!leg) startLeg();
      if (leg.first == null) leg.first = p;
      const mult = ev.dart_score_multiplier ?? 1;
      const base = ev.dart_score ?? 0;
      const total = ev.dart_score_total ?? base * mult;
      const label = base === 0 ? "0" : base === 25 ? (mult === 2 ? "BULL" : "25") : (mult === 3 ? "T" : mult === 2 ? "D" : "") + base;
      if (!visit || visit.p !== p || visit.darts.length >= 3 || visit.closed) {
        visit = { p, darts: [], score: 0, left: left[p], start: left[p], closed: false };
        leg.visits.push(visit);
      }
      visit.darts.push(label);
      if (ev.is_bust) {
        visit.score = 0;
        visit.left = visit.start;
        visit.closed = true;
      } else {
        visit.score += total;
        visit.left = visit.start - visit.score;
      }
      left[p] = visit.left;
      if (visit.left === 0 && mult === 2) { visit.closed = true; endLeg(p); }
      continue;
    }
    if (type === "score_change") {
      // Authoritative remaining scores after a visit.
      if (!leg || !visit) continue;
      const rem = [null, null];
      rem[side("home")] = ev.home_score;
      rem[side("away")] = ev.away_score;
      if (rem[visit.p] != null && rem[visit.p] !== visit.left) {
        visit.left = rem[visit.p];
        visit.score = visit.start - visit.left;
        left[visit.p] = visit.left;
      }
      visit.closed = true;
      continue;
    }
    if (type === "period_score") {
      // Sent after each leg: which set it belonged to, and who won it.
      const winner = side(ev.competitor);
      if (leg && leg.visits.length) endLeg(winner);
      else if (done.length && done[done.length - 1].winner == null) done[done.length - 1].winner = winner;
      const si = (parseInt(ev.period, 10) || 1) - 1;
      sets[si] = sets[si] || { legs: [] };
      sets[si].legs.push(...done);
      done = [];
    }
  }
  if (leg && leg.visits.length) done.push(leg); // leg in progress
  if (done.length) {
    const si = Math.max(0, sets.findLastIndex((s) => s && s.legs.length));
    sets[si] = sets[si] || { legs: [] };
    sets[si].legs.push(...done);
  }
  for (const s of sets) if (s) for (const l of s.legs) for (const v of l.visits) { delete v.start; delete v.closed; }
  return { sets: sets.filter(Boolean) };
}

// Sportradar's own per-player match statistics, oriented to the site's order.
export function buildStats(src, comps, side) {
  const list = src?.statistics?.totals?.competitors || [];
  if (!list.length) return null;
  const out = [null, null];
  for (const c of list) {
    const q = c.qualifier || (comps.find((x) => x.id === c.id) || {}).qualifier;
    const p = side(q);
    if (p == null) continue;
    const s = c.statistics || {};
    out[p] = {
      avg: num(s.average_3_darts),
      n180: num(s.scores_180s),
      n140: num(s.scores_140s_plus),   // 140–179 (Sportradar's bands don't overlap)
      n100: num(s.scores_100s_plus),   // 100–139
      hiCo: num(s.highest_checkout),
      coPct: num(s.checkout_percentage),
      checkouts: num(s.checkouts),
    };
  }
  return out;
}
const num = (v) => (v == null || v === "" || isNaN(+v) ? null : +v);
