#!/usr/bin/env python3
"""Write the Arabic faces of IBM Plex Sans Arabic without their TrueType hinting.

The hinting snaps Arabic's horizontal strokes (the baseline joins) to whole pixels. At the app's body sizes (16 to
17px) that draws Medium with strokes twice as thick as Regular, nearly as heavy as SemiBold, while the Latin faces
step evenly (measured 2026-12-01 in Chrome on Windows: ink of Regular, Medium, SemiBold at 16px was 507, 797, 858
hinted and 580, 756, 859 unhinted, against 888, 1157, 1323 for IBM Plex Sans). Without hinting the three weights
step as Latin does, in both themes.

Reads the woff2 files @fontsource/ibm-plex-sans-arabic installs, writes ui/src/fonts/. Needs fontTools with brotli:

  python ui/scripts/unhint_fonts.py
"""
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.ttLib.tables import ttProgram

UI = Path(__file__).resolve().parent.parent
SOURCE = UI / "node_modules" / "@fontsource" / "ibm-plex-sans-arabic"
OUT = UI / "src" / "fonts"
WEIGHTS = (400, 500, 600)
# Smoothing only, at every size: no grid fitting (gasp flags GASP_DOGRAY and GASP_SYMMETRIC_SMOOTHING).
SMOOTH_ONLY = 0x000A


def unhint(src: Path, dst: Path) -> None:
    font = TTFont(src)
    for table in ("fpgm", "prep", "cvt "):
        if table in font:
            del font[table]
    glyf = font["glyf"]
    for name in glyf.keys():
        glyph = glyf[name]
        glyph.expand(glyf)
        if hasattr(glyph, "program"):
            glyph.program = ttProgram.Program()
            glyph.program.fromBytecode(b"")
    font["gasp"].gaspRange = {0xFFFF: SMOOTH_ONLY}
    font["maxp"].maxSizeOfInstructions = 0
    font.flavor = "woff2"
    font.save(dst)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for w in WEIGHTS:
        dst = OUT / f"ibm-plex-sans-arabic-arabic-{w}-unhinted.woff2"
        unhint(SOURCE / "files" / f"ibm-plex-sans-arabic-arabic-{w}-normal.woff2", dst)
        print(dst.relative_to(UI))
    # The faces are under the SIL Open Font License, which travels with them.
    (OUT / "OFL.txt").write_text((SOURCE / "LICENSE").read_text(encoding="utf-8"), encoding="utf-8")


if __name__ == "__main__":
    main()
