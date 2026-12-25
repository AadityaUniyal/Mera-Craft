"""Build the characters in Blender and export them as one glTF (Phase 6.5).

    blender --background --factory-startup --python art/blender/build_characters.py -- <out.glb> <stats.json>

Shapes follow the character sheets in docs/ART_DIRECTION.md: every silhouette differs (a coat cone with
a hat, a short candle, a winged hovering body, a flat ink dome, a hunched hood, a robed trader). Each
character faces south (+z). Parts the game animates separately are their own objects:
- keeper_bulb: the Keeper's pole lantern (Glow, coloured in the game);
- wick_flame: Wick's flame (Glow), which flickers and leans;
- tallow_wing: one right-hand wing with its hinge at the origin; the game mirrors and places four;
- shade_eyes: a Shade's two eyes (Glow).
All motion is procedural, in apps/web/lib/game/motion.ts; nothing here is rigged.
"""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kitlib import Piece, build_and_export  # noqa: E402


def keeper():
    """About 1.1 cells tall: coat cone, round head, wide hat, lantern pole held to the right."""
    p = Piece("keeper")
    p.cylinder(0, 0, 0.0, 0.72, 0.27, "coat", sides=10, r_top=0.12)  # coat
    p.cylinder(0, 0, 0.0, 0.06, 0.28, "wood_dark", sides=10, r_top=0.27)  # hem
    p.cylinder(0, 0, 0.66, 0.74, 0.14, "wood_dark", sides=10)  # collar
    p.ellipsoid(0, 0.84, 0.0, 0.14, 0.14, 0.14, "skin", rings=6, sides=10)  # head
    for x in (-0.05, 0.05):
        p.box(x - 0.018, 0.83, 0.115, x + 0.018, 0.87, 0.14, "iron")  # eyes
    p.cylinder(0, 0, 0.93, 0.96, 0.27, "wood_dark", sides=12)  # brim
    p.cylinder(0, 0, 0.96, 1.1, 0.13, "wood_dark", sides=10, r_top=0.1)  # crown
    p.box(0.1, 0.46, -0.04, 0.3, 0.52, 0.04, "coat")  # arm
    p.cylinder(0.31, 0.0, 0.12, 1.08, 0.022, "iron", sides=6)  # pole
    p.box(0.25, 1.06, -0.02, 0.4, 1.09, 0.02, "iron")  # hook
    p.cylinder(0.38, 0.0, 0.88, 0.9, 0.07, "iron", sides=6)  # lantern floor
    p.cylinder(0.38, 0.0, 1.01, 1.04, 0.075, "iron", sides=6, r_top=0.03)  # lantern cap
    return p


def keeper_bulb():
    p = Piece("keeper_bulb")
    p.ellipsoid(0.38, 0.955, 0.0, 0.055, 0.06, 0.055, "ember", rings=4, sides=6, glow=True)
    return p


def wick():
    """A short wax candle (0.5 cells) with two dot eyes; the flame is a separate part."""
    p = Piece("wick")
    p.cylinder(0, 0, 0.0, 0.4, 0.18, "cream", sides=10, r_top=0.165)  # wax body
    p.ellipsoid(0, 0.4, 0.0, 0.165, 0.05, 0.165, "cream", rings=4, sides=10, top_only=True)  # melted top
    for x, z, h in ((0.12, 0.13, 0.3), (-0.15, 0.06, 0.24), (0.02, -0.17, 0.27)):
        p.box(x - 0.025, h, z - 0.025, x + 0.025, 0.42, z + 0.025, "cream")  # drips
    for x in (-0.06, 0.06):
        p.box(x - 0.022, 0.24, 0.16, x + 0.022, 0.31, 0.19, "iron")  # eyes
    p.cylinder(0, 0, 0.42, 0.5, 0.012, "wood_dark", sides=4)  # wick
    return p


def wick_flame():
    p = Piece("wick_flame")
    p.ellipsoid(0, 0.56, 0.0, 0.065, 0.08, 0.065, "kiln", rings=4, sides=6, glow=True)
    p.cylinder(0, 0, 0.6, 0.72, 0.055, "kiln", sides=6, r_top=0.0, glow=True)
    return p


def tallow():
    """The moth's body (hovering is done in the game): thorax, abdomen, head, eyes, antennae."""
    p = Piece("tallow")
    p.ellipsoid(0, 0.0, 0.06, 0.11, 0.1, 0.12, "tallow", rings=4, sides=8)  # thorax
    p.ellipsoid(0, -0.01, -0.15, 0.085, 0.08, 0.17, "tallow", rings=4, sides=8)  # abdomen
    p.ellipsoid(0, 0.03, 0.2, 0.07, 0.065, 0.06, "tallow", rings=4, sides=8)  # head
    for s in (-1, 1):
        p.box(s * 0.035, 0.03, 0.245, s * 0.065, 0.07, 0.27, "iron")  # eyes
        p.box(s * 0.02 - 0.008, 0.08, 0.23, s * 0.02 + 0.008, 0.2, 0.25, "wood_dark")  # antenna stalk
        p.box(min(s * 0.02, s * 0.1), 0.19, 0.24, max(s * 0.02, s * 0.1), 0.21, 0.27, "wood_dark")  # antenna tip
    return p


def tallow_wing():
    """The right forewing, hinge on the body's side at the origin, spreading to +x."""
    p = Piece("tallow_wing")
    p.box(0.0, -0.006, -0.1, 0.22, 0.006, 0.13, "wing")
    p.box(0.22, -0.006, -0.06, 0.36, 0.006, 0.15, "wing")
    p.box(0.36, -0.006, 0.0, 0.42, 0.006, 0.13, "wing")
    return p


def shade():
    """A flat ink puddle (about 1.1 cells wide) rising into a low dome."""
    p = Piece("shade")
    p.cylinder(0, 0, 0.0, 0.04, 0.55, "ink", sides=14, r_top=0.5)  # puddle
    p.ellipsoid(0, 0.04, 0.0, 0.38, 0.3, 0.38, "ink", rings=6, sides=12, top_only=True)  # dome
    return p


def shade_eyes():
    p = Piece("shade_eyes")
    for x in (-0.11, 0.11):
        p.ellipsoid(x, 0.22, 0.285, 0.05, 0.06, 0.03, "eye", rings=4, sides=6, glow=True)
    return p


def snuff():
    """The ember thief: a low hunched hood with a loot sack on its back."""
    p = Piece("snuff")
    p.cylinder(0, -0.02, 0.0, 0.36, 0.22, "snuff", sides=7, r_top=0.15)  # cloak
    p.ellipsoid(0, 0.4, 0.06, 0.15, 0.13, 0.15, "snuff", rings=4, sides=8)  # hood
    p.ellipsoid(0, 0.39, 0.15, 0.09, 0.08, 0.05, "ink", rings=4, sides=8)  # face hole
    for x in (-0.035, 0.035):
        p.box(x - 0.015, 0.39, 0.19, x + 0.015, 0.415, 0.205, "eye")  # eyes (not emissive)
    p.ellipsoid(0, 0.3, -0.2, 0.15, 0.15, 0.12, "cart_wood", rings=4, sides=8)  # sack
    p.box(-0.02, 0.43, -0.22, 0.02, 0.48, -0.18, "wood_dark")  # sack tie
    return p


def fence():
    """The trader: a robed figure with a wide turban and a pack frame; the offer sign is the game's."""
    p = Piece("fence")
    p.cylinder(0, 0, 0.0, 0.7, 0.28, "fence", sides=8, r_top=0.15)  # robe
    p.cylinder(0, 0, 0.3, 0.36, 0.23, "wood_dark", sides=8, r_top=0.22)  # sash
    p.ellipsoid(0, 0.82, 0.0, 0.14, 0.14, 0.14, "skin", rings=6, sides=10)  # head
    for x in (-0.05, 0.05):
        p.box(x - 0.018, 0.82, 0.115, x + 0.018, 0.86, 0.14, "iron")  # eyes
    p.ellipsoid(0, 0.95, -0.01, 0.18, 0.1, 0.18, "haze", rings=4, sides=10)  # turban
    p.box(-0.2, 0.25, -0.34, 0.2, 0.75, -0.18, "cart_wood")  # pack
    p.box(-0.22, 0.75, -0.36, 0.22, 0.8, -0.16, "wood_dark")  # pack lid
    return p


PIECES = [keeper, keeper_bulb, wick, wick_flame, tallow, tallow_wing, shade, shade_eyes, snuff, fence]


def main() -> None:
    build_and_export(PIECES, "build_characters.py", "characters")


main()
