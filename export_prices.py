"""
Export a price matrix from Cello_EU_Shipping_Costs_verified_v2.xlsx.

The workbook is the single source of truth. This script only reads it.
Run it again after any rate-card change, then redeploy the app.

Usage:
    python3 /mnt/skills/public/xlsx/scripts/recalc.py Cello_EU_Shipping_Costs_verified_v2.xlsx
    python3 export_prices.py Cello_EU_Shipping_Costs_verified_v2.xlsx prices.json

The recalc step is not optional. openpyxl reads cached values, and a workbook
saved without recalculating returns None for every formula.
"""

import json
import sys
from datetime import date

import openpyxl

DESTINATIONS = [
    ("Germany", 15),
    ("Netherlands", 17),
    ("Belgium", 19),
    ("France", 21),
    ("Italy", 23),
    ("Poland", 25),
    ("Spain", 27),
    ("Sweden", 29),
]

# DHL's published energy surcharge. Used only as a sensitivity on the DPD side,
# where the real percentage has never been supplied and is set to zero in the model.
DPD_STRESS = 1.0325

NOT_A_PRICE = {"n/a", "no rate", "Freight required", "Weight missing", ""}


def num(v):
    """Return a rounded float for a real price, or None for a status string."""
    if isinstance(v, (int, float)):
        return round(float(v), 2)
    return None


def read_sheet(ws, first_row, last_row, kind, range_col, notes_col, weight_col):
    products = []
    for r in range(first_row, last_row + 1):
        model = ws.cell(r, 2).value
        if not model:
            continue

        prices, unpriced = {}, []
        for name, col in DESTINATIONS:
            dpd_raw, dhl_raw = ws.cell(r, col).value, ws.cell(r, col + 1).value
            dpd, dhl = num(dpd_raw), num(dhl_raw)

            entry = {
                "dpd": dpd,
                "dhl": dhl,
                "dpdStatus": None if dpd is not None else str(dpd_raw),
                "dhlStatus": None if dhl is not None else str(dhl_raw),
            }

            if dpd is not None and dhl is not None:
                entry["cheapest"] = "DPD" if dpd < dhl else "DHL"
                # DPD prices exclude an unknown energy surcharge, so a narrow DPD
                # win is not a win. Stress the DPD side and see if it holds.
                entry["closeCall"] = dpd < dhl and dpd * DPD_STRESS > dhl
            elif dpd is not None:
                entry["cheapest"], entry["closeCall"] = "DPD", False
            elif dhl is not None:
                entry["cheapest"], entry["closeCall"] = "DHL", False
            else:
                entry["cheapest"], entry["closeCall"] = None, False
                unpriced.append(name)

            prices[name] = entry

        carton_l = ws.cell(r, 3).value
        products.append({
            "model": str(model),
            "kind": kind,
            "group": ws.cell(r, 1).value,
            "range": ws.cell(r, range_col).value if range_col else "Current range",
            "carton": {
                "l": carton_l,
                "w": ws.cell(r, 4).value,
                "h": ws.cell(r, 5).value,
                "girth": num(ws.cell(r, 8).value),
            },
            "weightKg": ws.cell(r, weight_col).value,
            "dpdStatus": ws.cell(r, 11).value,
            "dhlService": ws.cell(r, 13).value,
            "priceable": carton_l is not None and len(unpriced) < len(DESTINATIONS),
            "notes": ws.cell(r, notes_col).value or "",
            "prices": prices,
        })
    return products


def main(src, dest):
    wb = openpyxl.load_workbook(src, data_only=True)

    detail = wb["Detail by Model"]
    nontv = wb["Non-TV Products"]

    products = read_sheet(detail, 6, detail.max_row, "TV", 31, 32, 7)
    products += read_sheet(nontv, 6, 15, "Non-TV", None, 31, 7)

    # Sanity check: a workbook that was not recalculated returns None everywhere.
    priced = sum(1 for p in products if p["priceable"])
    if priced == 0:
        sys.exit("No prices found. Run recalc.py on the workbook first.")

    payload = {
        "meta": {
            "generated": date.today().isoformat(),
            "source": src,
            "productCount": len(products),
            "priceableCount": priced,
            "currency": "EUR",
            "vat": "excluded",
            "origin": "Cello EDC, Düsseldorf",
            "caveats": [
                "DHL figures are Cello's contracted rates, reconciled to the July 2026 invoices. "
                "They include Sperrgut where triggered, Maut/CO2, the 3.25% energy surcharge on "
                "national, and GoGreen.",
                "DPD figures are myDPD list prices plus surcharges plus the EUR 0.35 toll. No DPD "
                "invoices have been supplied and DPD's energy surcharge is unknown and set to zero, "
                "so every DPD price is understated. Treat DPD as indicative, not quotable.",
                "closeCall marks any lane where DPD wins by less than 3.25%, the size of DHL's "
                "energy surcharge. Those could flip once the real DPD figure is loaded.",
                "Germany has no DPD price. The myDPD list is DPD Germany's outbound European list "
                "and the domestic German rate card has not been loaded.",
                "Excluded: DHL's EUR 34.95 monthly fee, the EUR 0.49 coding charge, returns, "
                "November and December peak surcharges, transport insurance, and VAT.",
                "Packed weight for TVs is net weight plus a 1.5 kg allowance. Non-TV products use "
                "actual gross weights from the spec sheets.",
            ],
        },
        "destinations": [d for d, _ in DESTINATIONS],
        "products": products,
    }

    with open(dest, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2, ensure_ascii=False)

    print(f"{len(products)} products written to {dest}, {priced} priceable")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "Cello_EU_Shipping_Costs_verified_v2.xlsx",
         sys.argv[2] if len(sys.argv) > 2 else "prices.json")
