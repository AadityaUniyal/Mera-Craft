# Audit of MINDCRAFT v0 (before the Lanternfall rebuild)

The previous version of this repository is preserved at the git tag **`legacy/mindcraft-v0`**. To browse it:

```bash
git checkout legacy/mindcraft-v0
```

This document records what an audit in December 2026 found in that version, and why most of it was removed instead of polished. The claims were checked by reading the code, hashing the files and running the models. File paths refer to the legacy tag.

## Summary

The README described a production-grade embodied-AI platform. In practice:

- **No AI shown in the browser was a trained policy acting on correct inputs.**
- Several features presented as real were simulated.

The rebuild starts from one principle: **every AI claim on screen must be true and checkable**.

## Findings

### 1. In-browser models were untrained or near-untrained
- `explorer_v2.onnx`, `guardian_v1.onnx` and `builder_v1.onnx` were **byte-identical** (one SHA-256 across all three), and so were their INT8 versions. The "three characters" were one network.
- Run on 500 environment observations:
  - `master_v6_minecraft.onnx` chose the same action ("place block") **500 of 500 times**;
  - `explorer_v1.onnx` output a near-uniform distribution (entropy ≈ ln 10).
- `ml/export/export_character_models.py` silently exported a randomly initialised network whenever a checkpoint was missing.
- `models/metadata/master_v6_minecraft.json` listed a SHA-256 that did not match the shipped file.

### 2. Browser observations did not match the training environment
`components/voxel/VoxelCanvas.tsx` built its 42-number observation in a different layout from both Python environments:
- some slots were never filled;
- threat sensing used one slot instead of four;
- an angle feature used the wrong modulo and could leave its range;
- scales and thresholds differed.

A correctly trained model would still have acted on the wrong inputs.

### 3. Simulated features presented as real
- `/api/ai/train` generated "training curves" from an exponential decay plus `Math.random()` noise. The AI Studio page displayed them as live training. The route had no authentication.
- The in-game NPCs (`lib/game/ai-entity.ts`) were scripted steering with random wandering, with `isModelReal: true` and `confidence: 94.5` hardcoded.
- `lib/ai/browser-inference.ts` silently fell back to a heuristic when the model failed to load.

### 4. Model architecture claims overstated
`ml/models/advanced_spatial_actor_critic.py`:
- **Attention:** the "multi-head attention" ran over a single key token. Softmax over one key is always 1, so it reduced to a linear projection.
- **Memory:** the GRU "temporal memory" was skipped in both distillation and the exported `forward()`, so the deployed model had no memory.
- **"DAgger":** the training was plain behavioural cloning of a five-rule teacher. The reported 100% accuracy was measured on the training set.

### 5. Security issues in the web backend
- **Verification bypass:** `app/api/auth/verify-email/route.ts` accepted the hardcoded code `123456` for any account.
- **Unauthenticated profile reads:** `GET /api/game?gameId=…` returned any player's game profile without login. The ownership filter applied only when the caller *was* logged in.
- **Cookie-only route protection:** `middleware.ts` protected `/admin` only by checking that an auth cookie existed. Individual admin API routes did verify the role.

The whole backend was removed. The new game needs no accounts.

### 6. Third-party IP
The game used Minecraft names, characters, skins (via Crafatar) and a Minecraft-styled UI. The rebuild uses an original world and cast, and CI fails the build if those terms reappear.

## What was kept
Nothing was ported directly. These ideas will be re-implemented cleanly in later milestones, with the legacy tag as reference:
- the seeded world generator;
- procedural WebAudio;
- the CleanRL-style PPO loop, with its truncation-bootstrap bug fixed;
- the evaluation-loop pattern;
- the security headers.

## Lesson
Validate the full path from training to deployment, not just the model: identical artefacts, training/serving input parity, honest fallbacks and held-out evaluation. The new project enforces each of these in CI.
