"""Lanternfall simulation v2: districts, height, and four agent roles (docs/SIM_SPEC_V2.md)."""

from .brains import Cast, RandomLighter, ScriptedLighter, ScriptedMerchant, ScriptedThief, ShadeTeam
from .obs import OBS_DIM, observe
from .sim import SPEC, Sim, generate_world, world_hash

__all__ = [
    "Cast",
    "OBS_DIM",
    "RandomLighter",
    "SPEC",
    "ScriptedLighter",
    "ScriptedMerchant",
    "ScriptedThief",
    "ShadeTeam",
    "Sim",
    "generate_world",
    "observe",
    "world_hash",
]
