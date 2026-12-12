// Parses bracket data out of a Wikipedia article's wikitext.
// Works with any of Wikipedia's bracket templates that use the
// standard |RDn-teamNN= / |RDn-scoreNN= / |RDn-seedNN= parameters.
(function (root) {
  "use strict";

  // Return every {{template}} in the text (outermost first), with its body.
  function findTemplates(text) {
    const out = [];
    let i = 0;
    while (i < text.length) {
      const start = text.indexOf("{{", i);
      if (start < 0) break;
      let depth = 0, j = start;
      for (; j < text.length - 1; j++) {
        if (text[j] === "{" && text[j + 1] === "{") { depth++; j++; }
        else if (text[j] === "}" && text[j + 1] === "}") {
          depth--; j++;
          if (depth === 0) break;
        }
      }
      if (depth !== 0) break; // unbalanced; give up on the rest
      out.push(text.slice(start + 2, j - 1));
      i = j + 1;
    }
    return out;
  }

  // Split a template body on top-level pipes (ignoring those inside {{ }} and [[ ]]).
  function splitParams(body) {
    const parts = [];
    let depthT = 0, depthL = 0, cur = "";
    for (let i = 0; i < body.length; i++) {
      const two = body.substr(i, 2);
      if (two === "{{") { depthT++; cur += two; i++; continue; }
      if (two === "}}") { depthT--; cur += two; i++; continue; }
      if (two === "[[") { depthL++; cur += two; i++; continue; }
      if (two === "]]") { depthL--; cur += two; i++; continue; }
      if (body[i] === "|" && depthT === 0 && depthL === 0) { parts.push(cur); cur = ""; continue; }
      cur += body[i];
    }
    parts.push(cur);
    return parts;
  }

  // Turn a wikitext cell such as "{{flagicon|ENG}} '''[[Luke Littler]]'''" into "Luke Littler".
  function cleanName(raw) {
    let s = raw.replace(/<ref[^>]*\/>/gi, "").replace(/<ref[\s\S]*?<\/ref>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "");
    // Templates: keep the athlete name from {{flagathlete|[[Name]]|ENG}}-style, drop the rest.
    let guard = 0;
    while (s.includes("{{") && guard++ < 20) {
      s = s.replace(/\{\{([^{}]*)\}\}/g, (m, inner) => {
        const p = splitParams(inner);
        const name = p[0].trim().toLowerCase();
        if (name === "sortname" && p.length > 1) return p.slice(1, 3).join(" ");
        // Name-wrapping templates: {{PDCFlag|Luke Littler|avg=}}, {{PDCFlag|txt=Name|flag=POL}},
        // {{flagathlete|[[Name]]|ENG}}. Plain {{flagicon|ENG}} has no name and is dropped.
        if (/flag|athlete/.test(name) && p.length > 1) {
          for (const arg of p.slice(1)) {
            const m = arg.match(/^\s*(txt|name|player)\s*=([\s\S]*)$/i);
            if (m && m[2].trim()) return m[2];
          }
          const pos = p.slice(1).filter((a) => !/^\s*[\w-]+\s*=/.test(a));
          const cand = pos.find((a) => /[a-z]/.test(a) && !/^\s*[A-Z]{2,3}\s*$/.test(a));
          return cand || "";
        }
        return "";
      });
    }
    s = s.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1") // [[A|B]] -> B
      .replace(/<[^>]+>/g, "")
      .replace(/'{2,}/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return s;
  }

  function parseScore(raw) {
    const s = cleanName(raw);
    const m = s.match(/\d+/);
    return m ? parseInt(m[0], 10) : null;
  }

  function isPlaceholder(name) {
    return !name || /^(tbd|tba|bye|winner|loser|—|-|–)\b/i.test(name) || /^(qualifier|q\d+)$/i.test(name);
  }

  // Extract bracket templates: [{ rounds: {1: [{seed,name,score,bold}, ...], 2: [...]} }]
  function extractBrackets(wikitext) {
    const brackets = [];
    const visit = (text) => {
      for (const body of findTemplates(text)) {
        const params = splitParams(body);
        const rounds = {};
        let hasRd = false;
        for (const p of params.slice(1)) {
          const eq = p.indexOf("=");
          if (eq < 0) continue;
          const key = p.slice(0, eq).trim();
          const m = key.match(/^RD(\d+)-(team|score|seed)(\d+)(?:-?\d+)?$/i);
          if (!m) continue;
          hasRd = true;
          const r = +m[1], idx = +m[3] - 1, kind = m[2].toLowerCase();
          const val = p.slice(eq + 1);
          rounds[r] = rounds[r] || [];
          const slot = (rounds[r][idx] = rounds[r][idx] || {});
          if (kind === "team") {
            slot.name = cleanName(val);
            slot.bold = /'''/.test(val);
            const avg = val.match(/\bavg\s*=\s*(\d+(?:\.\d+)?)/i); // three-dart average in {{PDCFlag|…|avg=}}
            if (avg) slot.avg = parseFloat(avg[1]);
          }
          else if (kind === "score") slot.score = parseScore(val);
          else slot.seed = cleanName(val);
        }
        if (hasRd) brackets.push({ rounds });
        else if (body.includes("RD1-")) visit(body); // bracket nested inside another template
      }
    };
    visit(wikitext);
    return brackets;
  }

  // Build { draw: [128 names], results: [{a, b, sa, sb, boldA, boldB}], seeds: {name: seed} }
  function parseTournament(wikitext, drawSize) {
    const brackets = extractBrackets(wikitext);
    const pairsNeeded = drawSize / 2;
    const draw = [];
    const seeds = {};
    const results = [];

    for (const b of brackets) {
      for (const r of Object.keys(b.rounds)) {
        const slots = b.rounds[r];
        for (let i = 0; i + 1 < slots.length; i += 2) {
          const A = slots[i] || {}, B = slots[i + 1] || {};
          if (A.seed && A.name) seeds[A.name] = A.seed;
          if (B.seed && B.name) seeds[B.name] = B.seed;
          if (isPlaceholder(A.name) || isPlaceholder(B.name)) continue;
          results.push({
            a: A.name, b: B.name, sa: A.score ?? null, sb: B.score ?? null,
            boldA: !!A.bold, boldB: !!B.bold, avgA: A.avg ?? null, avgB: B.avg ?? null,
          });
        }
      }
    }

    // The draw: first-round slots of the big section brackets, in page order.
    for (const b of brackets) {
      const rd1 = b.rounds[1] || [];
      if (rd1.length < 16) continue; // skip small final-stage brackets
      for (let i = 0; i < rd1.length && draw.length < drawSize; i++) {
        const s = rd1[i] || {};
        draw.push(isPlaceholder(s.name) ? "" : s.name);
      }
      if (draw.length >= drawSize) break;
    }
    // Fallback: one single huge bracket, or nothing usable.
    if (draw.length < pairsNeeded && brackets.length) {
      draw.length = 0;
      const big = brackets.reduce((a, b) => ((b.rounds[1] || []).length > (a.rounds[1] || []).length ? b : a));
      for (const s of big.rounds[1] || []) draw.push(s && !isPlaceholder(s.name) ? s.name : "");
    }
    return { draw, results, seeds, bracketCount: brackets.length };
  }

  const api = { parseTournament, extractBrackets, cleanName, splitParams, findTemplates };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.WikiBracket = api;
})(this);
