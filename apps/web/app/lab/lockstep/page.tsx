import type { Metadata } from "next";
import Link from "next/link";
import LockstepDemo from "@/components/net/LockstepDemo";
import { DEFAULT_DELAY, HASH_EVERY, TICK_MS } from "@/lib/net/lockstep";
import { SITE, repoFile } from "@/lib/site";

export const metadata: Metadata = {
  title: `Lockstep · Lab · ${SITE.name}`,
  description: "Two copies of one night in one tab, kept in step by sending actions only, with a debug overlay.",
};

export default function LockstepPage() {
  return (
    <main className="mx-auto max-w-5xl px-6 py-14">
      <Link href="/lab/" className="text-sm text-paleeye/60 hover:text-ember">
        ← The lab
      </Link>
      <h1 className="mt-4 font-display text-5xl text-paleeye">Lockstep, offline</h1>
      <p className="mt-4 max-w-2xl text-paleeye/80">
        Rooms for 2–4 players will run one copy of the night in every browser and send only actions, never the
        world. Here, both copies run in this tab over a simulated network. The host collects every player&apos;s
        input, decides the trained Shades and the other characters, and sends each tick&apos;s actions; the guest only
        replays them. Every {HASH_EVERY} ticks both copies compare a hash of the whole state.
      </p>
      <ul className="mt-4 max-w-2xl list-disc space-y-1 pl-5 text-sm text-paleeye/70">
        <li>
          Your input lands {DEFAULT_DELAY} ticks ({DEFAULT_DELAY * TICK_MS} ms) after you press, by default, so it can
          reach the host in time. The host never waits while the round trip stays under that budget.
        </li>
        <li>Push the latency past it and the host waits for the guest instead of guessing; both copies stay identical.</li>
        <li>Change one number on the guest and the next hash check stops both copies, naming the tick.</li>
      </ul>
      <div className="mt-8">
        <LockstepDemo />
      </div>
      <p className="mt-8 text-xs text-paleeye/50">
        Tests:{" "}
        <a className="underline underline-offset-4 hover:text-ember" href={repoFile("apps/web/lib/net/lockstep.test.ts")}>
          lib/net/lockstep.test.ts
        </a>{" "}
        (two players over the simulated network give Python&apos;s state hash on every tick; injected faults are caught
        at the next check). The network here is simulated; real browsers connect in Phase 7.2.
      </p>
    </main>
  );
}
