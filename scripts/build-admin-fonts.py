#!/usr/bin/env python3
"""
관리 콘솔 글꼴 부분 집합 만들기

작성자: 최진호
작성일: 2026-12-11

관리 콘솔은 글꼴을 외부에서 받지 않고 assets/admin/fonts/의 파일을 쓴다. 화면 코드에서 아이콘 이름을
새로 쓰거나 지웠으면 이 스크립트로 아이콘 글꼴을 다시 만든다.

  - Material Symbols Outlined: 화면 코드(assets/admin)의 문자열 가운데 아이콘 이름인 것만 남긴다.
    admin.css가 쓰는 축 값(FILL 0, wght 300, GRAD 0, opsz 24)으로 고정한 정적 글꼴이다.
  - JetBrains Mono: 라틴 문자와 문장 부호, 화살표, 상자 그리기 문자만 남긴 가변 글꼴(wght 100~800)이다.

원본 글꼴 받는 곳
  - https://github.com/google/material-design-icons (variablefont/MaterialSymbolsOutlined[FILL,GRAD,opsz,wght].woff2)
  - https://github.com/JetBrains/JetBrainsMono/releases (fonts/variable/JetBrainsMono[wght].ttf)

의존: fonttools, brotli (pip install fonttools brotli)

사용:
  python3 scripts/build-admin-fonts.py --symbols <MaterialSymbolsOutlined 원본> --mono <JetBrainsMono[wght].ttf>
"""

import argparse
import re
import sys
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset

ROOT       = Path(__file__).resolve().parent.parent
ADMIN_DIR  = ROOT / "assets" / "admin"
OUT_DIR    = ADMIN_DIR / "fonts"
ICON_AXES  = {"FILL": 0, "wght": 300, "GRAD": 0, "opsz": 24}
MONO_TEXT_RANGES = [
    (0x0020, 0x007E), (0x00A0, 0x00FF), (0x2010, 0x2027), (0x2030, 0x205E),
    (0x2190, 0x21FF), (0x2212, 0x2212), (0x2500, 0x257F), (0x25A0, 0x25FF),
]
NAME_LITERAL = re.compile(r"""["'`]([a-z][a-z0-9_]{1,48})["'`]""")


def used_strings():
    """화면 코드의 문자열 리터럴 가운데 아이콘 이름 꼴인 것을 모은다."""
    names = set()
    for path in ADMIN_DIR.rglob("*"):
        if path.suffix not in (".js", ".html") or "vendor" in path.parts:
            continue
        names.update(NAME_LITERAL.findall(path.read_text(encoding="utf-8")))
    return names


def ligature_lookups(font):
    """GSUB의 합자 하위 표. 확장(type 7)으로 싸인 표도 꺼낸다."""
    for lookup in font["GSUB"].table.LookupList.Lookup:
        for sub in lookup.SubTable:
            real = sub.ExtSubTable if lookup.LookupType == 7 else sub
            if getattr(real, "LookupType", lookup.LookupType) == 4:
                yield real


def build_symbols(src, names):
    font  = TTFont(src)
    chars = {glyph: chr(code) for code, glyph in font.getBestCmap().items()}

    keep_glyphs, found = set(), set()
    for table in ligature_lookups(font):
        for first, ligs in list(table.ligatures.items()):
            kept = []
            for lig in ligs:
                text = chars.get(first, "") + "".join(chars.get(g, "") for g in lig.Component)
                if text in names:
                    kept.append(lig)
                    keep_glyphs.add(lig.LigGlyph)
                    found.add(text)
            if kept:
                table.ligatures[first] = kept
            else:
                del table.ligatures[first]

    font = instancer.instantiateVariableFont(font, ICON_AXES)
    letters = "".join(sorted({c for name in found for c in name}))
    options = subset.Options()
    options.flavor          = "woff2"
    # Material Symbols는 아이콘 이름을 필수 합자(rlig)로 바꾼다
    options.layout_features = ["rlig", "liga"]
    options.notdef_outline  = True
    sub = subset.Subsetter(options)
    sub.populate(text=letters, glyphs=sorted(keep_glyphs))
    sub.subset(font)
    out = OUT_DIR / "material-symbols-outlined.woff2"
    font.flavor = "woff2"
    font.save(out)
    return out, sorted(found)


def build_mono(src):
    font = TTFont(src)
    options = subset.Options()
    options.flavor          = "woff2"
    options.layout_features = ["*"]
    unicodes = [c for lo, hi in MONO_TEXT_RANGES for c in range(lo, hi + 1)]
    sub = subset.Subsetter(options)
    sub.populate(unicodes=unicodes)
    sub.subset(font)
    out = OUT_DIR / "jetbrains-mono.woff2"
    font.flavor = "woff2"
    font.save(out)
    return out


def main():
    parser = argparse.ArgumentParser(description="관리 콘솔 글꼴 부분 집합을 만든다")
    parser.add_argument("--symbols", required=True, help="Material Symbols Outlined 가변 글꼴 원본")
    parser.add_argument("--mono", required=True, help="JetBrains Mono 가변 글꼴 원본(JetBrainsMono[wght].ttf)")
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    icons_out, icons = build_symbols(args.symbols, used_strings())
    mono_out = build_mono(args.mono)
    print(f"{icons_out.relative_to(ROOT)}: 아이콘 {len(icons)}개, {icons_out.stat().st_size:,}B")
    print(f"{mono_out.relative_to(ROOT)}: {mono_out.stat().st_size:,}B")
    return 0


if __name__ == "__main__":
    sys.exit(main())
