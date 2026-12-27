/**
 * Debug overlay for one lockstep peer: where it is in the night, how far ahead it can run, how long
 * it has waited, and the hash checks. Reads the peer's public fields only; the parent re-renders it.
 */

import { HASH_EVERY, TICK_MS, type LockstepPeer } from "@/lib/net/lockstep";

const hex = (h: number) => "0x" + (h >>> 0).toString(16).padStart(8, "0");

export default function LockstepOverlay({
  name,
  peer,
  prediction,
}: {
  name: string;
  peer: LockstepPeer;
  /** Own-Keeper prediction, when this screen draws one (rooms, Phase 7.3). */
  prediction?: { on: boolean; checked: number; wrong: number };
}) {
  const s = peer.stats;
  const d = peer.desync;
  const seat = peer.slot < 0 ? "watching" : `lighter ${peer.slot}`;
  const rows: [string, string][] = [
    ["role", `${peer.isHost ? "host" : "client"} · ${seat}`],
    ["tick", `${peer.tick}${peer.done ? " (dawn)" : ""}`],
    ["input delay", `${peer.room.delay} ticks · ${peer.room.delay * TICK_MS} ms`],
    ["ready ahead", `${peer.buffered} ticks`],
    [peer.isHost ? "waits for inputs" : "late frames", `${s.stalls} · ${Math.round(s.stallMs)} ms`],
    ["hash checks", `${s.checksOk} ok · every ${HASH_EVERY} ticks`],
    ["last check", s.lastCheck < 0 ? "none yet" : `tick ${s.lastCheck}`],
  ];
  if (peer.isHost) rows.push(["messages refused", String(s.rejected)]);
  if (prediction)
    rows.push([
      "own prediction",
      prediction.on ? `on · ${prediction.wrong} of ${prediction.checked} ticks corrected` : "off",
    ]);
  return (
    <div className="rounded-md border border-paleeye/15 bg-ink/80 p-3 font-mono text-xs text-paleeye/80" aria-live="polite">
      <div className="mb-2 flex items-center justify-between">
        <span className="font-sans text-sm text-paleeye">{name}</span>
        <span className={d ? "text-kiln" : "text-moss"}>{d ? "DESYNC" : "in step"}</span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-paleeye/50">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {d && (
        <p className="mt-2 text-kiln">
          Hashes differ at tick {d.tick}: here {hex(d.local)}, {d.peer} {hex(d.remote)}. Stopped.
        </p>
      )}
    </div>
  );
}
