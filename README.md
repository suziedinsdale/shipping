# Cello Shipping Cost Lookup

An internal, read-only web page for looking up what it costs to ship one unit
of a product out of the Düsseldorf EDC to eight EU destinations. Pick a
country, search for a model, and read the cheapest carrier and price.

It is a static site. It consumes `prices.json` and does nothing but look
values up and display them. **No pricing logic lives in the app** — the rate
cards, weight bands, girth thresholds, Sperrgut rules and surcharge stacking
all live in `Cello_EU_Shipping_Costs_verified_v2.xlsx`, and that workbook is
the single source of truth. See [`docs/BRIEF.md`](docs/BRIEF.md).

## Contents

| File | What it is |
| --- | --- |
| `index.html`, `styles.css`, `app.js` | The app. Vanilla, no build step, no dependencies. |
| `prices.json` | The data the app reads. Generated from the workbook — never hand-edited. |
| `export_prices.py` | Reads the workbook and writes `prices.json`. |
| `netlify.toml`, `_headers`, `robots.txt` | Deploy config and security headers. |
| `package.json` | Convenience scripts (see below). |
| `docs/BRIEF.md` | The original build brief. |

## Running it locally

No build, no install. Serve the folder over HTTP (opening `index.html` as a
`file://` URL will not work because the app fetches `prices.json`):

```
npm start          # python3 -m http.server 8080
```

Then open **http://localhost:8080/?auth=none**.

The `?auth=none` override disables the sign-in gate and only works on
`localhost` — it has no effect on a deployed site, so the confidential rates
stay gated in production. See *Authentication* below.

## Updating the prices

The workbook is the source of truth. After any rate-card change, regenerate
`prices.json` and redeploy. Three steps, wired as one script:

```
npm run update-prices     # runs recalc, then export
<deploy>                  # commit prices.json and push, or drag-drop to your host
```

Under the hood:

```
python3 recalc.py Cello_EU_Shipping_Costs_verified_v2.xlsx      # npm run recalc
python3 export_prices.py Cello_EU_Shipping_Costs_verified_v2.xlsx prices.json   # npm run export
```

**The recalc step is not optional.** `openpyxl` reads cached values, so a
workbook that has been written but not recalculated returns `None` for every
formula. `export_prices.py` exits with an error if that happens rather than
shipping an empty file.

Two things must sit next to the scripts for the update to run:

- `Cello_EU_Shipping_Costs_verified_v2.xlsx` — the workbook. Not committed to
  this repo; keep it in the shared location it already lives in.
- `recalc.py` — the recalculation helper. It ships with the `xlsx` skill
  (`/mnt/skills/public/xlsx/scripts/recalc.py`). Copy it in beside the
  workbook, or point `npm run recalc` at its full path.

`prices.json` is committed so the site can deploy without the workbook present.

## Authentication

These are Cello's contracted DHL rates. A shared, open link is not
acceptable. Pick one of two approaches; the app supports both via the
`AUTH_MODE` constant at the top of `app.js`.

### Recommended — Cloudflare Access (`AUTH_MODE = 'edge'`)

Cloudflare Access gates the whole site **at the edge**, before any file is
served. That is the only option here that also protects `prices.json` itself
— a client-side login cannot, because the JSON is still a fetchable URL once
the page has loaded.

1. Deploy to Cloudflare Pages (or put any host behind a Cloudflare zone).
2. In **Zero Trust → Access → Applications**, add a self-hosted app for the
   site's hostname, with a policy allowing your team (e.g. emails ending
   `@cello…`, or a specific list). Free tier covers up to 50 users.
3. Set `AUTH_MODE = 'edge'` in `app.js` and redeploy. The app then renders
   directly, trusting that Access has already authenticated the visitor.

### Alternative — Netlify Identity (`AUTH_MODE = 'netlify'`, the default)

Netlify Identity is coded into the app: unauthenticated visitors see a
sign-in screen and never reach the prices in the UI.

1. Deploy to Netlify.
2. Enable **Identity** on the site, set registration to *Invite only*, and
   invite your team.
3. Leave `AUTH_MODE = 'netlify'` (the default). The Identity widget is
   already wired up in `index.html` and `app.js`.

**Honest limitation:** Netlify Identity gates the *UI*, but `prices.json`
remains fetchable by anyone who knows its URL, because it is a static asset.
For rates this sensitive, prefer Cloudflare Access, or put the Netlify site
behind Netlify's role-based visitor access on a paid tier. Do not rely on the
client-side gate alone if the deployment is reachable from the public
internet.

`AUTH_MODE = 'none'` disables the gate entirely and is for local development
only. Never deploy a public site with it.

## How the app reads a result

For the selected country, each product falls into one of these states, all
handled explicitly and never by inventing a number:

| State | Shown as |
| --- | --- |
| Both carriers priced | The cheapest carrier and price; both on expand |
| DPD wins by < 3.25% | **Too close to call** — both numbers, no winner declared |
| DHL only (all of Germany, plus anything over DPD's limits) | The DHL price, noting DPD has no rate |
| DPD only | The DPD price, flagged indicative |
| Pallet freight | "Pallet freight — not a parcel", no number |
| No carton / weight yet | "Not priced", with the reason and any notes |

Every DPD figure is flagged **indicative** on the result itself: it is a list
price with the energy surcharge set to zero, so it is understated and must not
be quoted to a customer as final.

All prices are **EUR, VAT excluded**, ex the Düsseldorf EDC. See the
*About these prices* panel in the app for the full caveats and known gaps.
