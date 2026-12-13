# Oche

Oche (said "ockey") is a darts site. Its first page is a bracket for the PDC World Darts Championship, live at https://darts.wordswithwinston.com. The brand guide, logo files and colours are in `brand/` (served at `/brand/`).

## World Championship bracket

A bracket for the 128-player PDC World Darts Championship that you can play with, and that updates itself with real results.

- **Live results:** the page pulls the draw and scores from the Wikipedia article (default: "2027 PDC World Darts Championship") every 2 minutes, straight from your browser. You can switch the article under **More**.
- **Predict:** click a player to pick them to win. Your picks carry forward through later rounds, get ✓ or ✗ once the real result is in, and score 1, 2, 4… 64 points per round.
- **Enter results:** if Wikipedia is slow, switch to this mode and click the real winners yourself.
- **Rename:** double-click a first-round name to change it.
- **Export / import** your picks under **More** to share them with friends.

Everything you change is saved in your browser only.

## Match pages
Click **›** on any match to open its page (`#match-ROUND-MATCH`, e.g. `#match-0-0`). It shows the set score, three-dart averages, a stats comparison, and each player's earlier results, all from Wikipedia.

Set-by-set, leg-by-leg and throw-by-throw detail comes from Sportradar's Darts API through the Worker in `worker/index.js` (mapping in `worker/sportradar.js`), which keeps the API key on the server. To switch it on, add a **Secret** named `SPORTRADAR_API_KEY` (or `sport-api`) to the `dart-tournament` Worker in the Cloudflare dashboard (Settings → Variables and Secrets). Set `SPORTRADAR_ACCESS_LEVEL` in `wrangler.jsonc` to `trial` or `production` to match your plan. Check it with `/api/status`, and see Sportradar's raw data for a match with `/api/match?a=Luke%20Littler&b=Christian%20Kist&debug=1`.

## Running it
No build step is needed. Open `index.html` in a browser. Pushing to `main` deploys to Cloudflare automatically.

`claude-page/` holds the version published as a Claude page; it uses the root `parser.js` and `style.css` when published.
