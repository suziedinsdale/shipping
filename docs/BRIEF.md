# Cello shipping cost lookup: build brief

For Claude Code. Everything it needs to build the app without re-deriving the pricing model.

## What this is

An internal page where someone picks a product and a destination country and sees what it costs to ship one unit out of the Düsseldorf EDC. Read only. Nobody edits prices in the app.

## The one rule that matters

**Do not reimplement the pricing logic.** The rate cards, weight bands, girth thresholds, Sperrgut rules and surcharge stacking all live in `Cello_EU_Shipping_Costs_verified_v2.xlsx`, and the DHL side of that model has been reconciled line by line against ten real invoices. Rebuilding any of it in JavaScript creates a second source of truth that will drift the first time a carrier reprices, and it will drift silently because a wrong price still looks like a price.

The app consumes `prices.json` and does nothing but look values up and display them.

## Updating prices

Three steps, and they should be a single npm script:

```
python3 recalc.py Cello_EU_Shipping_Costs_verified_v2.xlsx
python3 export_prices.py Cello_EU_Shipping_Costs_verified_v2.xlsx prices.json
<deploy>
```

The recalc step is not optional. openpyxl reads cached values, so a workbook that has been written but not recalculated returns `None` for every formula. The export script exits with an error if that happens rather than shipping an empty file.

## Data shape

```jsonc
{
  "meta": {
    "generated": "2026-08-13",
    "currency": "EUR",
    "vat": "excluded",
    "caveats": ["...", "..."]        // display these, see below
  },
  "destinations": ["Germany", "Netherlands", "Belgium", "France",
                   "Italy", "Poland", "Spain", "Sweden"],
  "products": [
    {
      "model": "C43RK4K",
      "kind": "TV",                  // "TV" or "Non-TV"
      "group": "43\"",               // screen size, or category for non-TV
      "range": "Current range",      // or "Legacy range"
      "carton": { "l": 106.5, "w": 63, "h": 13, "girth": 258.5 },
      "weightKg": 8.04,              // packed weight as priced
      "dpdStatus": "Parcel",
      "dhlService": "Sperrgut",
      "priceable": true,
      "notes": "",
      "prices": {
        "Netherlands": {
          "dpd": 17.25,
          "dhl": 43.21,
          "dpdStatus": null,         // string when there is no price
          "dhlStatus": null,
          "cheapest": "DPD",
          "closeCall": false
        }
      }
    }
  ]
}
```

108 products, 89 of them priceable.

## Behaviour the app must get right

**Show the cheapest option as the answer.** Both figures can be available on request, but the headline should be one carrier and one number. People will quote whatever is largest on the page.

**Never invent a price.** When `dpd` or `dhl` is `null`, the sibling `dpdStatus` / `dhlStatus` field says why, and it is one of `no rate`, `Freight required`, `n/a` or `Weight missing`. Render that text. Do not fall back to a nearby model, do not show zero, do not hide the row.

**Handle the four states explicitly:**

| State | What to show |
| --- | --- |
| Both carriers priced | Cheapest carrier and price, other available on expand |
| DHL only (all of Germany, plus anything over DHL's limits) | The DHL price, noting DPD has no rate for that lane |
| Neither priced, `Freight required` | "Pallet freight required, not a parcel" and no number |
| `priceable: false` | "Not priced. Carton dimensions outstanding." Show the `notes` field |

**Surface the DPD caveat on the result itself.** Every DPD figure is a list price with the energy surcharge set to zero, because DPD has never supplied theirs. That means DPD prices are understated against DHL, and DPD wins on most lanes partly for that reason. A DPD number is indicative and must not be quoted to a customer as final. Put that next to the price, not in a footer.

**`closeCall` means do not trust the winner.** It flags any lane where DPD wins by less than 3.25%, which is the size of DHL's energy surcharge and therefore inside the margin of error on the DPD side. There are 25 such lanes, mostly Spain and Sweden at the small screen sizes. Show those as "too close to call, confirm before quoting" rather than declaring DPD the winner.

**Legacy and current range.** Both are in the file and both still ship. Default the list to everything, but let people filter, and label each result so nobody prices a discontinued model by accident.

## Suggested build

Static site, no backend. The JSON is small enough to load in full and filter client side.

Search box with fuzzy matching on model code, because people will type `C43RK` and `c43rk4k` and expect both to work. Destination as a segmented control rather than a dropdown, there are only eight. Result as a single card.

Mobile first. This will mostly be used by someone standing in a warehouse or on a call.

## Authentication is required

These are Cello's contracted DHL rates. A shared link is not acceptable. Netlify Identity or Cloudflare Access both do proper logins on a free tier and either is fine.

## Known gaps to display somewhere

- No DPD domestic German rate card has been loaded, so Germany is DHL only. Robert is the contact for sourcing it.
- DPD's energy surcharge is unknown. When it arrives it goes in one cell on the DPD Rate Card tab and every price recalculates.
- Six models have no carton dimensions: C2426TZF, C2426TZH, C3225TZ, C4025TZ, C5025TZ4K, and CQ6525TZ. The last is held out separately because its source carton is the 50 inch box.
- Declared parcel weights have been running under actual. DHL re-weighed 33 parcels in June and recharged EUR 42.92. The model uses net weight plus a 1.5 kg allowance for TVs, which sits inside the gap DHL measured, but it is an allowance rather than a measurement.
