# Player data

Lanternfall learns from people only if they say yes. This page says exactly what that means.

## Default: nothing leaves your device

Sharing is **off** until you tick *Share my runs to help train Wick* on the start screen.
Without it, a finished night stays in your browser and no request is made.
A build also sends nothing unless it was deployed with `NEXT_PUBLIC_RUNS_ENDPOINT` set.

## What one shared run contains

Defined in [`apps/web/lib/runs/record.ts`](../apps/web/lib/runs/record.ts), about 2 KB:

| Field | Example | Why |
|---|---|---|
| `v`, `spec` | `3`, `2.0.0` | Rules version, so old runs are never mixed with new rules |
| `seed`, `mode` | `23170`, `race` | Which map and mode |
| `agentBrain` | `scripted-v2@1` | Which AI you played with or against |
| `shadeBrain` | `shades-ppo@30775b76` | Which brain moved the Shades (scripted or trained) |
| `human` | 900 digits `0`–`7` | Your action on each tick (stay, N, S, E, W, interact, use tool, ping) |
| `agent` | 900 digits | The AI's actions, so the run can be checked by replay |
| `humanScore`, `agentScore` | `12`, `30` | Scores at dawn |
| `anonId` | random UUID | Groups your runs together, made in your browser when you opt in |

Version 3 records (from Phase 6.2b) add `shadeBrain`, because the Shades can now be the trained team.
Version 2 records (from Phase 6.1, sim v2 on one Canal Walk district) had scripted Shades and replaced
version 1 (sim v1, digits `0`–`5`, `scripted@1`). Versions 1 and 2 still validate and replay, and they
are never mixed because `v` and `spec` are stored with every run. The trained Shades sample their moves,
but from a random stream seeded by the map seed, so a run still replays exactly.

Not collected: name, email, account, IP address, user agent, device, location, timestamps
from your device. The server adds only the time it received the run.

## Turning it off

Untick the box. The anonymous id is deleted from your browser at once, and later runs are not sent.
Runs already sent stay linked to an id that nobody, including the project, can tie back to you.
If you want them deleted, open a GitHub issue with the id shown in your browser's
local storage (`lanternfall.anonId`) **before** you opt out.

## How the data is used

1. Each run is re-simulated (`replayRunRecord`). Runs whose AI actions or scores don't reproduce are dropped.
2. Valid runs train a behaviour-cloned model of human play (Week 6, `GAME_PLAN.md` §5.4),
   which in turn is used to train Wick.
3. People whose runs were used for training are excluded from the blind Wick evaluation,
   so the model is never tested on players it learned from.

Raw runs are not published. Aggregate counts and model cards are.
