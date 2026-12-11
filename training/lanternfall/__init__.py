"""Lanternfall training environment (Python reference of docs/SIM_SPEC.md)."""

from .brains import RandomBrain, ScriptedBrain
from .env import LanternfallEnv
from .obs import OBS_DIM, observe
from .sim import SPEC, Sim, generate_map, map_hash

__all__ = [
    "LanternfallEnv",
    "OBS_DIM",
    "RandomBrain",
    "SPEC",
    "ScriptedBrain",
    "Sim",
    "generate_map",
    "map_hash",
    "observe",
]
