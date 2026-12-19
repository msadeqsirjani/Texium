"""Extract Material Symbols Rounded glyphs as SVG paths at the settings hosted
LaTeX editors use: FILL 1 (or 0 for outlined icons), wght 400, GRAD 0, opsz 20.

Usage: python3 symbols.py FONT.woff2 icons.json OUTPUT.json
Requires fontTools and brotli. The output is committed, so builds need neither.
"""
import json
import sys

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont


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
    source, mapping, output = sys.argv[1:4]
    icons = json.load(open(mapping))
    values = [v for v in icons["components"].values() if not v.startswith("text:")]
    names = {v.split("@")[0] for v in values if "@" not in v} | set(icons["sprite"].values())
    outlined = {v.split("@")[0] for v in values if v.endswith("@outline")} | {icons["sprite"][s] for s in icons["spriteBoth"]}
    result = {}
    for fill, wanted in ((1, names), (0, outlined)):
        font = instantiateVariableFont(TTFont(source), {"FILL": fill, "wght": 400, "GRAD": 0, "opsz": 20})
        for name, d in paths(font, wanted).items():
            result.setdefault(name, {})["fill" if fill else "outline"] = d
    json.dump(result, open(output, "w"), indent=0, sort_keys=True)


main()
