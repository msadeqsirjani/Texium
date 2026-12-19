"""Extract Material Symbols Rounded glyphs as SVG paths from the two static font
slices Overleaf ships: FILL 1 and FILL 0, both at wght 400, GRAD 0, opsz 20.

Usage: python3 symbols.py FILLED.woff2 UNFILLED.woff2 icons.json OUTPUT.json
Requires fontTools and brotli. The output is committed, so builds need neither.
"""
import json
import sys

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont


def ligatures(font):
    names = {glyph: chr(code) for code, glyph in font.getBestCmap().items()}
    found = {}
    for lookup in font["GSUB"].table.LookupList.Lookup:
        for table in lookup.SubTable:
            table = getattr(table, "ExtSubTable", table)
            for first, sets in getattr(table, "ligatures", {}).items():
                for ligature in sets:
                    parts = [first, *ligature.Component]
                    if all(part in names for part in parts):
                        found["".join(names[part] for part in parts)] = ligature.LigGlyph
    return found


def paths(font, wanted):
    glyphs = font.getGlyphSet()
    table = ligatures(font)
    result = {}
    for name in sorted(wanted):
        if name not in table:
            raise SystemExit(f"Material Symbols has no icon named {name}")
        pen = SVGPathPen(glyphs, ntos=lambda n: f"{n:.1f}".rstrip("0").rstrip("."))
        # Font units grow upward from the baseline; SVG y grows downward.
        glyphs[table[name]].draw(TransformPen(pen, (1, 0, 0, -1, 0, 0)))
        result[name] = pen.getCommands()
    return result


def main():
    filled, unfilled, mapping, output = sys.argv[1:5]
    icons = json.load(open(mapping))
    values = [v for v in icons["components"].values() if not v.startswith("text:")]
    values += icons["sprite"].values()
    values += [icons["sprite"][name] + "@outline" for name in icons["spriteBoth"]]
    names = {v for v in values if "@" not in v}
    outlined = {v.split("@")[0] for v in values if v.endswith("@outline")}
    result = {}
    for kind, source, wanted in (("fill", filled, names), ("outline", unfilled, outlined)):
        for name, d in paths(TTFont(source), wanted).items():
            result.setdefault(name, {})[kind] = d
    json.dump(result, open(output, "w"), indent=0, sort_keys=True)


main()
