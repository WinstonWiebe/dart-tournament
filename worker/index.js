// Oche Worker: serves the site and fetches match detail from Sportradar's Darts API.
// The API key stays here, as the SPORTRADAR_API_KEY secret, and never reaches the browser.
//
//   GET /api/status                      -> { configured, accessLevel }
//   GET /api/match?a=NAME&b=NAME         -> { found, status, detail } for the match between two players,
//                                           with detail oriented so player 0 is `a` (see match.js for its shape)
//   GET /api/match?a=..&b=..&debug=1     -> also returns Sportradar's raw summary and timeline, to check the mapping

const BASE = "https://api.sportradar.com/darts";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      if (url.pathname === "/api/status") {
        return json({ configured: !!apiKey(env), accessLevel: level(env), variables: varNames(env) }, 0);
      }
      if (url.pathname === "/api/match") {
        if (!apiKey(env)) return json({ found: false, error: "not_configured" }, 60);
        const a = url.searchParams.get("a") || "", b = url.searchParams.get("b") || "";
        if (!a || !b) return json({ error: "a and b are required" }, 0, 400);
        return json(await matchDetail(env, ctx, a, b, url.searchParams.has("debug")), 15);
      }
      return json({ error: "not_found" }, 0, 404);
    } catch (e) {
      return json({ found: false, error: String(e.message || e) }, 0, 502);
    }
  },
};

const level = (env) => env.SPORTRADAR_ACCESS_LEVEL || "trial";
// The key's secret name: SPORTRADAR_API_KEY, or "sport-api" as it was added in the dashboard.
// Matched loosely (case, spaces and punctuation ignored) in case the name was typed slightly differently.
function apiKey(env) {
  if (env.SPORTRADAR_API_KEY) return String(env.SPORTRADAR_API_KEY).trim();
  for (const [k, v] of Object.entries(env)) {
    const n = k.toLowerCase().replace(/[^a-z]/g, "");
    if ((n === "sportapi" || n === "sportradarapikey" || n === "sportradarkey") && typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}
// Names (never values) of the variables this Worker can see, to help set it up.
const varNames = (env) => Object.keys(env).filter((k) => k !== "ASSETS");

function json(body, maxAge = 0, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${maxAge}` },
  });
}

// Fetch from Sportradar, cached at Cloudflare's edge for `ttl` seconds to save the API quota.
async function sr(env, ctx, path, ttl) {
  const clean = `${BASE}/${level(env)}/v2/en/${path}`;
  const cache = caches.default;
  const cacheKey = new Request(clean);
  const hit = await cache.match(cacheKey);
  if (hit) return hit.json();
  const res = await fetch(`${clean}?api_key=${encodeURIComponent(apiKey(env))}`, {
    headers: { "x-api-key": apiKey(env), accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Sportradar ${res.status} for ${path}`);
  const data = await res.json();
  ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(data), {
    headers: { "content-type": "application/json", "cache-control": `public, max-age=${ttl}` },
  })));
  return data;
}

// "Littler, Luke" or "Luke Littler" -> "lukelittler"
function normName(n) {
  let s = String(n || "");
  if (s.includes(",")) { const [last, first] = s.split(",", 2); s = `${first} ${last}`; }
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

let lastPick = null; // for debug output
async function currentSeason(env, ctx) {
  if (env.SPORTRADAR_SEASON_ID) return env.SPORTRADAR_SEASON_ID;
  const { competitions = [] } = await sr(env, ctx, "competitions.json", 86400);
  const comp = competitions.find((c) => /pdc world (darts )?championship/i.test(c.name) && !/women|youth|junior|senior/i.test(c.name));
  if (!comp) throw new Error("PDC World Championship not found in Sportradar competitions");
  const { seasons = [] } = await sr(env, ctx, `competitions/${comp.id}/seasons.json`, 86400);
  if (!seasons.length) throw new Error("No seasons found for " + comp.name);
  // The season running today; otherwise the latest one that has started (Sportradar lists future seasons early).
  const today = new Date().toISOString().slice(0, 10);
  seasons.sort((x, y) => String(y.start_date || "").localeCompare(String(x.start_date || "")));
  const pick = seasons.find((x) => x.start_date && x.start_date <= today && (!x.end_date || today <= x.end_date))
    || seasons.find((x) => x.start_date && x.start_date <= today)
    || seasons[seasons.length - 1];
  lastPick = { competition: comp, season: pick };
  return pick.id;
}

async function matchDetail(env, ctx, a, b, debug) {
  const season = await currentSeason(env, ctx);
  const { summaries = [] } = await sr(env, ctx, `seasons/${season}/summaries.json`, 60);
  const na = normName(a), nb = normName(b);
  const summary = summaries.find((s) => {
    const names = (s.sport_event?.competitors || []).map((c) => normName(c.name));
    return names.includes(na) && names.includes(nb);
  });
  if (!summary) {
    const out = { found: false, season };
    if (debug) out.debug = {
      picked: lastPick,
      matchCount: summaries.length,
      sample: summaries.slice(0, 15).map((s) => ({
        id: s.sport_event?.id, start: s.sport_event?.start_time,
        names: (s.sport_event?.competitors || []).map((c) => c.name),
        status: s.sport_event_status?.status,
      })),
    };
    return out;
  }

  const comps = summary.sport_event.competitors || [];
  const homeIsA = normName((comps.find((c) => c.qualifier === "home") || comps[0]).name) === na;
  const side = (q) => (q === "home" ? (homeIsA ? 0 : 1) : q === "away" ? (homeIsA ? 1 : 0) : null);
  const status = summary.sport_event_status || {};
  const live = /live|inprogress|started/i.test(String(status.status || ""));
  const closed = /closed|ended|complete/i.test(String(status.status || ""));

  let timeline = null;
  if (live || closed) {
    timeline = await sr(env, ctx, `sport_events/${summary.sport_event.id}/timeline.json`, closed ? 86400 : 15);
  }
  const detail = buildDetail(timeline, status, side);
  detail.stats = buildStats(timeline || summary, comps, side);
  const out = {
    found: true,
    eventId: summary.sport_event.id,
    status: status.status || null,
    live,
    sets: [side("home") === 0 ? status.home_score : status.away_score, side("home") === 0 ? status.away_score : status.home_score],
    detail,
  };
  if (debug) out.raw = { summary, timeline };
  return out;
}

// Turn Sportradar's timeline into { sets: [ { score, legs: [ { winner, first, visits } ] } ] }.
function buildDetail(timeline, status, side) {
  const sets = [];
  // Set scores (legs per set) from the period scores, oriented to a/b.
  for (const p of status.period_scores || []) {
    const i = (p.number || sets.length + 1) - 1;
    sets[i] = sets[i] || { legs: [] };
    const h = p.home_score ?? 0, w = p.away_score ?? 0;
    sets[i].score = side("home") === 0 ? [h, w] : [w, h];
  }
  const events = (timeline && (timeline.timeline || timeline.events)) || [];
  let si = 0, leg = null, visit = null;
  const left = [501, 501];
  const set = () => (sets[si] = sets[si] || { legs: [] });
  const newLeg = () => {
    leg = { winner: null, first: null, visits: [] };
    set().legs.push(leg);
    left[0] = left[1] = 501;
    visit = null;
  };

  for (const ev of events) {
    const type = String(ev.type || "");
    if (/period_start|set_start/.test(type)) {
      const n = ev.period || ev.period_number || ev.number;
      si = n ? n - 1 : sets[si] && sets[si].legs.length ? si + 1 : si;
      leg = null;
      continue;
    }
    if (/leg_start/.test(type)) { newLeg(); continue; }

    const isDart = type === "dart" || ev.dart_score != null || ev.dart_score_total != null;
    if (isDart) {
      const p = side(ev.competitor);
      if (p == null) continue;
      if (!leg) newLeg();
      if (leg.first == null) leg.first = p;
      const mult = ev.dart_score_multiplier ?? ev.multiplier ?? 1;
      const base = ev.dart_score ?? ev.score ?? 0;
      const total = ev.dart_score_total ?? base * mult;
      const label = base === 25 ? (mult === 2 ? "BULL" : "25") : base === 0 ? "0" : (mult === 3 ? "T" : mult === 2 ? "D" : "") + base;
      if (!visit || visit.p !== p || visit.darts.length >= 3 || visit.done) {
        visit = { p, darts: [], score: 0, left: left[p], start: left[p], done: false };
        leg.visits.push(visit);
      }
      visit.darts.push(label);
      visit.score += total;
      visit.left = visit.start - visit.score;
      if (ev.is_bust) { visit.score = 0; visit.left = visit.start; visit.done = true; }
      if (ev.is_gameshot || ev.is_checkout || visit.left === 0) { visit.left = 0; visit.done = true; leg.winner = p; }
      left[p] = visit.left;
      if (leg.winner != null) leg = null; // next dart starts a new leg
      continue;
    }

    // Leg won without dart detail: a score change naming the competitor.
    if (/score_change|leg_won|leg_end/.test(type) && ev.competitor) {
      const p = side(ev.competitor);
      if (leg && leg.winner == null) { leg.winner = p; leg = null; }
      else if (!leg && p != null) { newLeg(); leg.winner = p; leg = null; }
    }
  }
  for (const s of sets) if (s) for (const l of s.legs) for (const v of l.visits) { delete v.start; delete v.done; }
  return { sets: sets.filter(Boolean) };
}

// Per-player statistics Sportradar provides, if any, oriented to a/b.
function buildStats(src, comps, side) {
  const list = src?.statistics?.totals?.competitors || src?.statistics?.competitors || [];
  if (!list.length) return null;
  const out = [null, null];
  for (const c of list) {
    const q = c.qualifier || (comps.find((x) => x.id === c.id) || {}).qualifier;
    const p = side(q);
    if (p == null) continue;
    const s = c.statistics || c;
    out[p] = {
      avg: num(s.average_3_darts ?? s.average),
      n180: num(s.thrown_180 ?? s.scores_180),
      hiCo: num(s.highest_checkout),
      coPct: num(s.checkout_percentage),
    };
  }
  return out;
}
const num = (v) => (v == null || v === "" || isNaN(+v) ? null : +v);
