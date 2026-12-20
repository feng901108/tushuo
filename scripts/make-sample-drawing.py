"""Create the self-owned demo floor plan (DXF R2018) used by 图说.

Requires: pip install ezdxf (only needed when regenerating the demo drawing;
the generated DXF is checked in and does not need Python at runtime).
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

try:
    import ezdxf
    from ezdxf.enums import TextEntityAlignment
except ImportError as exc:  # pragma: no cover
    raise SystemExit("请先安装 ezdxf：python3 -m pip install ezdxf") from exc

OUT = Path(__file__).resolve().parent.parent / "demo" / "tea-bar-sample.dxf"


def rgb(r, g, b):
    return (r, g, b)


PALETTE = {
    "A-WALL": ("#2b2a26", (43, 42, 38), 7),
    "A-DOOR": ("#7a5235", (122, 82, 53), 30),
    "A-WINDOW": ("#2c8d9b", (44, 141, 155), 4),
    "A-FURN": ("#9b6b41", (155, 107, 65), 30),
    "A-JOINERY": ("#20848f", (32, 132, 143), 4),
    "A-PLANT": ("#4f7a55", (79, 122, 85), 3),
    "A-DIM": ("#b08a3e", (176, 138, 62), 2),
    "A-AXIS": ("#caa450", (202, 164, 80), 2),
    "A-TEXT": ("#37342e", (55, 52, 46), 7),
    "A-ACCENT": ("#b64b2f", (182, 75, 47), 1),
    "A-FLOOR": ("#d5ccbb", (213, 204, 187), 9),
}


def build():
    doc = ezdxf.new("R2018", setup=True)
    doc.header["$INSUNITS"] = 4  # millimetres
    doc.header["$MEASUREMENT"] = 1
    for name, (_hex, (r, g, b), aci) in PALETTE.items():
        layer = doc.layers.add(name, color=aci)
        layer.rgb = (r, g, b)

    m = doc.modelspace()

    def line(p1, p2, layer="A-WALL"):
        m.add_line(p1, p2, dxfattribs={"layer": layer})

    def poly(points, layer="A-FURN", close=False):
        m.add_lwpolyline(points, close=close, dxfattribs={"layer": layer})

    def rect(x1, y1, x2, y2, layer="A-FURN"):
        poly([(x1, y1), (x2, y1), (x2, y2), (x1, y2)], layer, close=True)

    def text(value, x, y, h=260, layer="A-TEXT", align=TextEntityAlignment.LEFT, rotation=0, width=1.0):
        t = m.add_text(
            value,
            dxfattribs={"height": h, "layer": layer, "rotation": rotation, "width": width},
        )
        t.set_placement((x, y), align=align)
        return t

    def wall_h(x1, x2, y, t=200, layer="A-WALL"):
        for yy in (y, y + t):
            line((x1, yy), (x2, yy), layer)
        for xx in (x1, x2):
            line((xx, y), (xx, y + t), layer)

    def wall_v(x, y1, y2, t=200, layer="A-WALL"):
        for xx in (x, x + t):
            line((xx, y1), (xx, y2), layer)
        for yy in (y1, y2):
            line((x, yy), (x + t, yy), layer)

    def circle(x, y, r, layer="A-FURN"):
        m.add_circle((x, y), r, dxfattribs={"layer": layer})

    def arc(x, y, r, a1, a2, layer="A-DOOR"):
        m.add_arc((x, y), r, a1, a2, dxfattribs={"layer": layer})

    # ---- shell: 18m x 10m, with a recessed entry at the bottom edge ----
    wall_h(0, 8500, 0, 200)
    wall_h(9700, 18000, 0, 200)
    wall_h(0, 18000, 9800, 200)
    wall_v(0, 0, 10000, 200)
    wall_v(17800, 0, 10000, 200)

    # windows (cyan frame lines inset in the 200mm wall)
    for x1, x2 in ((1700, 5100), (10100, 12300), (13700, 16900)):
        for yy in (9860, 9940):
            line((x1, yy), (x2, yy), "A-WINDOW")
        for xx in (x1, x2):
            line((xx, 9820), (xx, 9980), "A-WINDOW")
    for y1, y2 in ((2600, 4700), (6200, 8100)):
        for xx in (60, 140):
            line((xx, y1), (xx, y2), "A-WINDOW")
        for yy in (y1, y2):
            line((20, yy), (180, yy), "A-WINDOW")

    # ---- entry doors: double swing inward ----
    for hinge, sign in ((8500, 1), (9700, -1)):
        # hinge at the inner wall face, 540mm leaf
        line((hinge, 200), (hinge, 740), "A-DOOR")
        if sign == 1:
            arc(hinge, 200, 540, 0, 90)
        else:
            arc(hinge, 200, 540, 90, 180)
        line((hinge, 200), (hinge + sign * 540, 200), "A-DOOR")

    # ---- WC block ----
    wall_v(10840, 2000, 3000, 120)
    wall_v(10840, 3900, 5600, 120)
    wall_h(10840, 13160, 2000, 120)
    wall_h(10840, 13160, 5540, 120)
    wall_v(13040, 2000, 5600, 120)
    # two stalls
    for xx in (11730, 12380):
        line((xx, 4200), (xx, 5540), "A-WALL")
    for xx in (11420, 12450):
        m.add_ellipse((xx, 5120), major_axis=(280, 0), ratio=0.62, dxfattribs={"layer": "A-FURN"})
        line((xx - 250, 5420), (xx + 250, 5420), "A-FURN")
    circle(11120, 4480, 150, "A-FURN")
    circle(11120, 4120, 150, "A-FURN")
    # WC door (opens inward, into the stall wall side)
    line((10960, 3000), (11860, 3000), "A-DOOR")
    arc(10960, 3000, 900, 0, 90)

    # ---- kitchen ----
    wall_v(13340, 200, 3600, 120)
    wall_v(13340, 4500, 5460, 120)
    wall_h(13340, 17800, 5340, 120)
    # kitchen door
    line((13460, 3600), (14360, 3600), "A-DOOR")
    arc(13460, 3600, 900, 0, 90)

    # kitchen counters & equipment
    rect(13600, 500, 17100, 1120, "A-JOINERY")
    rect(13800, 630, 15100, 990, "A-JOINERY")
    rect(15400, 560, 16300, 1120, "A-JOINERY")
    rect(16450, 500, 17650, 1830, "A-JOINERY")
    rect(17060, 1900, 17700, 5100, "A-JOINERY")
    circle(17380, 4300, 220, "A-JOINERY")
    circle(17380, 3830, 220, "A-JOINERY")
    rect(13950, 3800, 14750, 5050, "A-JOINERY")
    for yy in (3980, 4260, 4540, 4820):
        line((13950, yy), (14750, yy), "A-JOINERY")
    text("RANGE", 15850, 760, 130, "A-TEXT", TextEntityAlignment.MIDDLE_CENTER)
    text("PREP", 14450, 750, 130, "A-TEXT", TextEntityAlignment.MIDDLE_CENTER)
    text("COLD", 17050, 1090, 130, "A-TEXT", TextEntityAlignment.MIDDLE_CENTER)
    text("SINK", 17380, 3380, 120, "A-TEXT", TextEntityAlignment.MIDDLE_CENTER)
    text("SHELF", 14350, 4580, 120, "A-TEXT", TextEntityAlignment.MIDDLE_CENTER)

    # ---- bar: L-shaped counter + back bar + stools ----
    bar_outline = [(11400, 7600), (15600, 7600), (15600, 7000), (12000, 7000), (12000, 5900), (11400, 5900)]
    poly(bar_outline, "A-JOINERY", close=True)
    poly([(11480, 7520), (15520, 7520), (15520, 7080), (12080, 7080), (12080, 5980), (11480, 5980)], "A-JOINERY")
    circle(15000, 7310, 160, "A-JOINERY")
    line((15000, 7460), (15000, 7560), "A-JOINERY")
    rect(11900, 9350, 15500, 9620, "A-JOINERY")
    for xx in range(11900 + 900, 15500, 900):
        line((xx, 9350), (xx, 9620), "A-JOINERY")
    for xx in (12050, 12350, 12650, 14650, 14950, 15250):
        line((xx, 9410), (xx, 9570), "A-FURN")
    for xx in (12300, 13000, 13700, 14400, 15100):
        circle(xx, 6670, 185, "A-FURN")
        arc(xx, 6670, 110, 180, 360, "A-FURN")
    text("BAR", 13800, 8330, 420, "A-TEXT", TextEntityAlignment.MIDDLE_CENTER)
    text("TEA BAR", 13700, 7920, 150, "A-TEXT", TextEntityAlignment.MIDDLE_CENTER)

    # ---- seating: banquette + four-tops + window twos ----
    rect(320, 1600, 1050, 8400, "A-FURN")
    for yy in (1600, 2700, 3800, 4900, 6000, 7100):
        line((320, yy), (1060, yy), "A-FURN")
    line((1050, 1600), (1050, 8400), "A-FURN")

    t4 = doc.blocks.new("T4")
    t2 = doc.blocks.new("T2")

    def table_block(blk, half_w, half_h):
        blk.add_lwpolyline([(-half_w, -half_h), (half_w, -half_h), (half_w, half_h), (-half_w, half_h)], close=True, dxfattribs={"layer": "A-FURN"})
        blk.add_lwpolyline([(-half_w + 70, -half_h + 70), (half_w - 70, -half_h + 70), (half_w - 70, half_h - 70), (-half_w + 70, half_h - 70)], close=True, dxfattribs={"layer": "A-FURN"})
        blk.add_circle((0, 0), 75, dxfattribs={"layer": "A-FURN"})

    def chair(blk, cx, cy, toward):
        """toward=-1 means chair is above the table, backrest at further edge."""
        w, d = 430, 360
        y1 = cy - d / 2
        y2 = cy + d / 2
        blk.add_lwpolyline([(cx - w / 2, y1), (cx + w / 2, y1), (cx + w / 2, y2), (cx - w / 2, y2)], close=True, dxfattribs={"layer": "A-FURN"})
        # backrest: the edge away from the table
        by = y2 if toward == -1 else y1
        blk.add_lwpolyline([(cx - w / 2 + 25, by - 120 if toward == -1 else by + 120), (cx + w / 2 - 25, by - 120 if toward == -1 else by + 120)], dxfattribs={"layer": "A-FURN"})
        blk.add_line((cx - w / 2 + 40, y1 + 35), (cx + w / 2 - 40, y1 + 35), dxfattribs={"layer": "A-FURN"})

    table_block(t4, 560, 330)
    for cx, cy, toward in ((-300, 565, -1), (300, 565, -1), (-300, -565, 1), (300, -565, 1)):
        chair(t4, cx, cy, toward)
    table_block(t2, 420, 315)
    chair(t2, 0, 545, -1)
    chair(t2, 0, -545, 1)

    for x, y in ((3200, 3000), (6300, 3000), (3200, 6000), (6300, 6000)):
        m.add_blockref("T4", (x, y), dxfattribs={"layer": "A-FURN"})
    for x, y in ((2900, 8200), (6100, 8200)):
        m.add_blockref("T2", (x, y), dxfattribs={"layer": "A-FURN"})

    # host stand + two small round cafe tables near the entry
    rect(10100, 1650, 10700, 2280, "A-JOINERY")
    circle(10400, 1965, 55, "A-JOINERY")
    text("HOST", 10400, 2380, 120, "A-TEXT", TextEntityAlignment.MIDDLE_CENTER)

    for cx, cy in ((7900, 3870), (7900, 4560)):
        circle(cx, cy, 270, "A-FURN")
        circle(cx, cy, 60, "A-FURN")
        for angle in (0, 180):
            ax = cx + math.cos(math.radians(angle)) * 430
            ay = cy + math.sin(math.radians(angle)) * 430
            circle(ax, ay, 130, "A-FURN")

    # plants: leaf rings at the entry and along window/corner spots
    for cx, cy, r in ((7960, 860, 235), (10240, 860, 235), (7480, 9220, 280), (16830, 9100, 270), (9800, 6200, 210)):
        circle(cx, cy, r, "A-PLANT")
        for i in range(5):
            a = math.radians(18 + i * 72)
            lx = cx + math.cos(a) * r * 0.48
            ly = cy + math.sin(a) * r * 0.48
            circle(lx, ly, r * 0.28, "A-PLANT")

    # entrance threshold / doormat + arrow
    rect(8620, 260, 9580, 800, "A-FLOOR")
    line((9100, 950), (9100, 2250), "A-ACCENT")
    line((9100, 2250), (8950, 1990), "A-ACCENT")
    line((9100, 2250), (9250, 1990), "A-ACCENT")
    text("ENTRY", 8830, 2450, 250, "A-ACCENT", TextEntityAlignment.MIDDLE_CENTER)

    # ---- structural columns on the grid ----
    for cx, cy in ((1800, 5000), (5400, 5000), (9000, 5000), (16200, 5000)):
        rect(cx - 130, cy - 130, cx + 130, cy + 130, "A-WALL")
        line((cx - 95, cy - 95), (cx + 95, cy + 95), "A-WALL")

    # ---- grid bubbles, axes and overall dimensions ----
    for i, x in enumerate((1800, 5400, 9000, 12600, 16200), start=1):
        line((x, -350), (x, 10480), "A-AXIS")
        for yy in (10800, -900):
            circle(x, yy, 260, "A-AXIS")
            text(str(i), x, yy, 220, "A-AXIS", TextEntityAlignment.MIDDLE_CENTER)
    for i, y in enumerate((1200, 5000, 8800)):
        line((-350, y), (18400, y), "A-AXIS")
        for xx in (-900, 18750):
            circle(xx, y, 260, "A-AXIS")
            text(chr(65 + i), xx, y, 220, "A-AXIS", TextEntityAlignment.MIDDLE_CENTER)

    # overall dims
    dy = 11180
    line((0, dy), (18000, dy), "A-DIM")
    for xx in (0, 18000):
        line((xx, dy - 190), (xx, dy + 190), "A-DIM")
    text("18000", 9000, dy + 330, 240, "A-DIM", TextEntityAlignment.MIDDLE_CENTER)
    dx = -1500
    line((dx, 0), (dx, 10000), "A-DIM")
    for yy in (0, 10000):
        line((dx - 190, yy), (dx + 190, yy), "A-DIM")
    text("10000", dx - 330, 5000, 240, "A-DIM", TextEntityAlignment.MIDDLE_CENTER, rotation=90)

    # room labels
    text("SEATING", 4700, 4530, 390, "A-TEXT", TextEntityAlignment.MIDDLE_CENTER)
    text("KITCHEN", 15250, 3000, 300, "A-TEXT", TextEntityAlignment.MIDDLE_CENTER)
    text("WC", 11920, 3150, 300, "A-TEXT", TextEntityAlignment.MIDDLE_CENTER)
    text("18 seats  ·  bar 6", 4700, 4040, 145, "A-TEXT", TextEntityAlignment.MIDDLE_CENTER)

    # ---- title block below the plan ----
    line((0, -1080), (18000, -1080), "A-TEXT")
    text("NEIGHBORHOOD TEA BAR  /  CONCEPT FLOOR PLAN", 0, -1410, 310, "A-TEXT")
    text("SCALE 1:50   ·   UNITS: mm   ·   FOR DESIGN REVIEW   ·   REV. A", 0, -1800, 150, "A-TEXT")
    text("TUSHUO SAMPLE DRAWING", 13700, -1780, 150, "A-ACCENT")

    OUT.parent.mkdir(parents=True, exist_ok=True)
    doc.saveas(OUT)
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes), entities: {len(m)}")


if __name__ == "__main__":
    build()
