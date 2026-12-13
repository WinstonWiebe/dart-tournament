// Oche Worker: serves the site and fetches darts data from Sportradar's Darts API.
// The API key stays here, as a secret, and never reaches the browser.
//
//   GET /api/status                -> { configured }
//   GET /api/match?a=NAME&b=NAME   -> { found, status, detail } for the match between two players,
//                                     oriented so player 0 is `a` (see match.js for the detail shape)
//   GET /api/schedule              -> { live, upcoming, recent } matches for the home page
//   GET /api/forms?p=A|B|C         -> { forms: { name: {played, won, avg, statMatches} | null }, pending: [names] }
//                                     short form for many players (home page favourites); fetches a few at a time
//   GET /api/form?a=NAME&b=NAME    -> each player's form over their recent matches in all events,
//                                     plus head-to-head, for previews of matches not yet played

import { buildDetail, buildStats } from "./sportradar.js";

const BASE = "https://api.sportradar.com/darts";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      if (url.pathname === "/api/status") return json({ configured: !!apiKey(env) }, 60);
      if (!apiKey(env)) return json({ found: false, error: "not_configured" }, 60);
      if (url.pathname === "/api/match") {
        const a = url.searchParams.get("a") || "", b = url.searchParams.get("b") || "";
        if (!a || !b) return json({ error: "a and b are required" }, 0, 400);
        return json(await matchDetail(env, ctx, a, b), 15);
      }
      if (url.pathname === "/api/schedule") return json(await schedule(env, ctx), 30);
      if (url.pathname === "/api/forms") {
        const names = (url.searchParams.get("p") || "").split("|").map((x) => x.trim()).filter(Boolean).slice(0, 40);
        const out = await formsFor(env, ctx, names);
        return json(out, out.pending.length ? 0 : 1800);
      }
      if (url.pathname === "/api/form") {
        const a = url.searchParams.get("a") || "", b = url.searchParams.get("b") || "";
        if (!a || !b) return json({ error: "a and b are required" }, 0, 400);
        return json(await form(env, ctx, a, b), 3600);
      }
      return json({ error: "not_found" }, 0, 404);
    } catch (e) {
      return json({ found: false, error: String(e.message || e) }, 0, 502);
    }
  },
};

const level = (env) => env.SPORTRADAR_ACCESS_LEVEL || "trial";

// The key's secret name: SPORTRADAR_API_KEY or "Sport-API", matched loosely (case and punctuation ignored).
function apiKey(env) {
  if (env.SPORTRADAR_API_KEY) return String(env.SPORTRADAR_API_KEY).trim();
  for (const [k, v] of Object.entries(env)) {
    const n = k.toLowerCase().replace(/[^a-z]/g, "");
    if ((n === "sportapi" || n === "sportradarapikey" || n === "sportradarkey") && typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

function json(body, maxAge = 0, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${maxAge}` },
  });
}

// Fetch from Sportradar, cached at Cloudflare's edge for `ttl` seconds to save the API quota.
// Network calls are spaced at least 1.1 s apart, as trial keys allow one request a second.
let lastCall = 0;
async function sr(env, ctx, path, ttl, cacheOnly = false) {
  const clean = `${BASE}/${level(env)}/v2/en/${path}`;
  const cache = caches.default;
  const cacheKey = new Request(clean);
  const hit = await cache.match(cacheKey);
  if (hit) return hit.json();
  if (cacheOnly) return undefined;
  const wait = lastCall + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
  const res = await fetch(`${clean}?api_key=${encodeURIComponent(apiKey(env))}`, {
    headers: { "x-api-key": apiKey(env), accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Sportradar ${res.status} for ${path.split("/")[0]}`);
  const data = await res.json();
  ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(data), {
    headers: { "content-type": "application/json", "cache-control": `public, max-age=${ttl}` },
  })));
  return data;
}

// "Littler, Luke" -> "Luke Littler"
function displayName(n) {
  const s = String(n || "");
  if (!s.includes(",")) return s.trim();
  const [last, first] = s.split(",", 2);
  return `${first.trim()} ${last.trim()}`;
}
// "Littler, Luke" or "Luke Littler" -> "lukelittler"
const normName = (n) => displayName(n).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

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
  return pick.id;
}

const isLive = (st) => /^(live|inprogress|in_progress|interrupted|suspended)$/i.test(String(st?.status || ""));
const isClosed = (st) => /closed|ended|complete/i.test(String(st?.status || ""));

async function summaries(env, ctx) {
  const season = await currentSeason(env, ctx);
  const { summaries = [] } = await sr(env, ctx, `seasons/${season}/summaries.json`, 60);
  return summaries;
}

async function matchDetail(env, ctx, a, b) {
  const list = await summaries(env, ctx);
  const na = normName(a), nb = normName(b);
  const summary = list.find((s) => {
    const names = (s.sport_event?.competitors || []).map((c) => normName(c.name));
    return names.includes(na) && names.includes(nb);
  });
  if (!summary) return { found: false };

  const comps = summary.sport_event.competitors || [];
  const homeIsA = normName((comps.find((c) => c.qualifier === "home") || comps[0]).name) === na;
  const side = (q) => (q === "home" ? (homeIsA ? 0 : 1) : q === "away" ? (homeIsA ? 1 : 0) : null);
  const status = summary.sport_event_status || {};
  const live = isLive(status), closed = isClosed(status);

  let timeline = null;
  if (live || closed) timeline = await sr(env, ctx, `sport_events/${summary.sport_event.id}/timeline.json`, closed ? 86400 : 15);
  const detail = buildDetail(timeline, status, side);
  detail.stats = buildStats(timeline || summary, comps, side);
  return {
    found: true,
    status: status.status || null,
    live,
    sets: [side("home") === 0 ? status.home_score : status.away_score, side("home") === 0 ? status.away_score : status.home_score],
    detail,
  };
}

// Live, upcoming and recent matches for the home page.
async function schedule(env, ctx) {
  const list = await summaries(env, ctx);
  const shape = (s) => {
    const comps = s.sport_event?.competitors || [];
    const home = comps.find((c) => c.qualifier === "home") || comps[0] || {};
    const away = comps.find((c) => c.qualifier === "away") || comps[1] || {};
    const st = s.sport_event_status || {};
    return {
      id: s.sport_event?.id,
      start: s.sport_event?.start_time || null,
      players: [displayName(home.name), displayName(away.name)],
      sets: [st.home_score ?? null, st.away_score ?? null],
      legs: (() => { const p = (st.period_scores || []).slice(-1)[0]; return p ? [p.home_score ?? 0, p.away_score ?? 0] : null; })(),
      status: st.status || null,
      winner: st.winner_id ? (st.winner_id === home.id ? 0 : st.winner_id === away.id ? 1 : null) : null,
    };
  };
  const withPlayers = list.filter((s) => (s.sport_event?.competitors || []).length === 2);
  const byStart = (x, y) => String(x.sport_event?.start_time || "").localeCompare(String(y.sport_event?.start_time || ""));
  const live = withPlayers.filter((s) => isLive(s.sport_event_status)).sort(byStart).map(shape);
  const upcoming = withPlayers.filter((s) => !isLive(s.sport_event_status) && !isClosed(s.sport_event_status)).sort(byStart).slice(0, 16).map(shape);
  const recent = withPlayers.filter((s) => isClosed(s.sport_event_status)).sort(byStart).reverse().slice(0, 8).map(shape);

  return { live, upcoming, recent };
}

// ---- Form across all events, for match previews ----

function competitorId(list, name) {
  const n = normName(name);
  for (const sm of list) for (const c of sm.sport_event?.competitors || []) if (normName(c.name) === n) return c.id;
  return null;
}

// One player's record over the matches Sportradar lists for them (all events, most recent first).
function playerForm(summaries, id) {
  const yearAgo = new Date(Date.now() - 365 * 86400e3).toISOString();
  const done = summaries
    .filter((sm) => isClosed(sm.sport_event_status) && (sm.sport_event?.competitors || []).some((c) => c.id === id))
    .filter((sm) => String(sm.sport_event?.start_time || "") >= yearAgo)
    .sort((x, y) => String(y.sport_event?.start_time || "").localeCompare(String(x.sport_event?.start_time || "")));
  let won = 0, avgSum = 0, avgN = 0, n180 = 0, n180Matches = 0, hiCo = null, co = 0, coTries = 0;
  const recent = [];
  for (const sm of done) {
    const st = sm.sport_event_status || {};
    const comps = sm.sport_event.competitors || [];
    const me = comps.find((c) => c.id === id), opp = comps.find((c) => c.id !== id) || {};
    const win = st.winner_id ? st.winner_id === id : null;
    if (win) won++;
    const mine = me.qualifier === "home" ? [st.home_score, st.away_score] : [st.away_score, st.home_score];
    if (recent.length < 5) {
      recent.push({
        date: sm.sport_event.start_time || null,
        event: sm.sport_event.sport_event_context?.competition?.name || "",
        opponent: displayName(opp.name),
        score: mine[0] != null ? mine : null,
        won: win,
      });
    }
    const stats = (sm.statistics?.totals?.competitors || []).find((c) => c.id === id)?.statistics;
    if (!stats) continue;
    const num = (v) => (v == null || v === "" || isNaN(+v) ? null : +v);
    const avg = num(stats.average_3_darts), t = num(stats.scores_180s), h = num(stats.highest_checkout);
    const c = num(stats.checkouts), pct = num(stats.checkout_percentage);
    if (avg) { avgSum += avg; avgN++; }
    if (t != null) { n180 += t; n180Matches++; }
    if (h != null && (hiCo == null || h > hiCo)) hiCo = h;
    if (c != null && pct) { co += c; coTries += c / (pct / 100); }
  }
  const first = done[done.length - 1]?.sport_event?.start_time || null;
  return {
    played: done.length,
    won,
    since: first,
    statMatches: avgN,
    avg: avgN ? Math.round((avgSum / avgN) * 100) / 100 : null,
    n180,
    n180PerMatch: n180Matches ? Math.round((n180 / n180Matches) * 10) / 10 : null,
    hiCo,
    coPct: coTries ? Math.round((co / coTries) * 1000) / 10 : null,
    recent,
  };
}

async function form(env, ctx, a, b) {
  const list = await summaries(env, ctx);
  const ids = [competitorId(list, a), competitorId(list, b)];
  if (!ids[0] || !ids[1]) return { found: false };
  const players = [];
  for (const id of ids) {
    const { summaries: sms = [] } = await sr(env, ctx, `competitors/${id}/summaries.json`, FORM_TTL);
    players.push(playerForm(sms, id));
  }
  let h2h = null;
  try {
    const v = await sr(env, ctx, `competitors/${ids[0]}/versus/${ids[1]}/summaries.json`, 21600);
    const pickList = (x) => (Array.isArray(x) ? x : x && (x.results || x.summaries || x.sport_events)) || [];
    const meetings = [...pickList(v.last_meetings), ...pickList(v.summaries), ...pickList(v.results)]
      .filter((sm) => sm.sport_event && isClosed(sm.sport_event_status));
    const wins = [0, 0];
    const last = meetings
      .sort((x, y) => String(y.sport_event?.start_time || "").localeCompare(String(x.sport_event?.start_time || "")))
      .map((sm) => {
        const st = sm.sport_event_status || {};
        const home = (sm.sport_event.competitors || []).find((c) => c.qualifier === "home") || {};
        const aHome = home.id === ids[0];
        const w = st.winner_id === ids[0] ? 0 : st.winner_id === ids[1] ? 1 : null;
        if (w != null) wins[w]++;
        return {
          date: sm.sport_event.start_time || null,
          event: sm.sport_event.sport_event_context?.competition?.name || "",
          score: [aHome ? st.home_score : st.away_score, aHome ? st.away_score : st.home_score],
          winner: w,
        };
      });
    h2h = { played: last.length, wins, last: last.slice(0, 5) };
  } catch {}
  return { found: true, players, h2h };
}

const FORM_TTL = 43200; // a player's match list is kept for 12 hours

// Short form for many players. Players already cached are free; the rest are fetched
// a few per request (the API allows one call a second) and reported as pending.
async function formsFor(env, ctx, names) {
  const list = await summaries(env, ctx);
  const forms = {}, pending = [];
  const started = Date.now();
  for (const name of names) {
    const id = competitorId(list, name);
    if (!id) { forms[name] = null; continue; }
    const path = `competitors/${id}/summaries.json`;
    let data = await sr(env, ctx, path, FORM_TTL, true);
    if (!data) {
      if (Date.now() - started > 8000) { pending.push(name); continue; }
      try { data = await sr(env, ctx, path, FORM_TTL); } catch { pending.push(name); continue; }
    }
    const f = playerForm(data.summaries || [], id);
    forms[name] = { played: f.played, won: f.won, avg: f.avg, statMatches: f.statMatches };
  }
  return { forms, pending };
}
