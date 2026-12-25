import type { Metadata } from "next";
import Link from "next/link";
import tallowResults from "../../../../eval/results.json";
import { tallowLab, type Estimate } from "@/lib/lab/tallow";
import { SITE, repoFile } from "@/lib/site";

export const metadata: Metadata = {
  title: `Lab · ${SITE.name}`,
  description: "How every AI character was trained and how it scores, read straight from the evaluation files.",
};

// Read at build time. The page only formats these numbers; lib/lab/*.ts throws if a field is missing.
const tallow = tallowLab(tallowResults);

const f1 = (x: number) => x.toFixed(1);
const f2 = (x: number) => x.toFixed(2);
const signed = (x: number, d = 1) => (x > 0 ? "+" : x < 0 ? "−" : "") + Math.abs(x).toFixed(d);

function Est({ v, fmt = f1 }: { v: Estimate | { lo: number; hi: number }; fmt?: (x: number) => string }) {
  if ("point" in v) {
    return (
      <span>
        {fmt(v.point)} <span className="text-paleeye/50">[{fmt(v.ci[0])}, {fmt(v.ci[1])}]</span>
      </span>
    );
  }
  return <span>{v.lo === v.hi ? fmt(v.lo) : `${fmt(v.lo)} to ${fmt(v.hi)}`}</span>;
}

function Rate({ v }: { v: number | { lo: number; hi: number } }) {
  if (typeof v === "number") return <span>{f2(v)}</span>;
  return <span>{`${f2(v.lo)}–${f2(v.hi)}`}</span>;
}

function Diff({ v }: { v: Estimate }) {
  return (
    <span>
      {signed(v.point)} <span className="text-paleeye/50">[{signed(v.ci[0])}, {signed(v.ci[1])}]</span>
    </span>
  );
}

export default function LabPage() {
  return (
    <main className="mx-auto max-w-5xl px-6 py-14">
      <Link href="/" className="text-sm text-paleeye/60 hover:text-ember">
        ← {SITE.name}
      </Link>
      <h1 className="mt-4 font-display text-5xl text-paleeye">The lab</h1>
      <p className="mt-4 max-w-2xl text-paleeye/80">
        How each AI character was trained and how it scores on maps it never saw in training. Every number below is
        read from an evaluation file in the repository when this site is built; none is typed in by hand. You can
        re-run the scripts and check them.
      </p>

      <section className="mt-12 rounded-2xl border border-paleeye/10 bg-night/60 p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-display text-3xl text-tallow">Tallow, the rival moth</h2>
          <span className="text-xs text-paleeye/50">
            {tallow.nights.toLocaleString("en")} {tallow.split} maps · evaluated {tallow.createdUtc.slice(0, 10)}
          </span>
        </div>
        <p className="mt-3 text-sm text-paleeye/75">
          Behaviour cloning of the hand-written brain, then PPO, on a laptop CPU. Tallow races a scripted Keeper for
          the most lit lanterns. Scores are interquartile means with 95% bootstrap intervals; &ldquo;margin&rdquo; is
          Tallow&rsquo;s score minus the Keeper&rsquo;s.
        </p>
        <div className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="text-xs uppercase tracking-wider text-paleeye/50">
              <tr>
                <th className="py-2 pr-4 font-normal">Policy</th>
                <th className="py-2 pr-4 font-normal">Tallow score</th>
                <th className="py-2 pr-4 font-normal">Margin</th>
                <th className="py-2 pr-4 font-normal">Win rate</th>
                <th className="py-2 font-normal">Scenarios</th>
              </tr>
            </thead>
            <tbody>
              {tallow.rows.map((row) => (
                <tr key={row.label} className="border-t border-paleeye/10">
                  <td className="py-2 pr-4">
                    <span className={row.label === "BC + PPO" ? "font-semibold text-ember" : ""}>{row.label}</span>
                    <span className="block text-xs text-paleeye/50">{row.note}</span>
                  </td>
                  <td className="py-2 pr-4">
                    <Est v={row.score} />
                  </td>
                  <td className="py-2 pr-4">
                    <Est v={row.diff} />
                  </td>
                  <td className="py-2 pr-4">
                    <Rate v={row.winRate} />
                  </td>
                  <td className="py-2">{row.scenarios}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="mt-5 space-y-2 text-sm text-paleeye/80">
          <li>
            PPO against its own behaviour-cloning start, same maps: margin <Diff v={tallow.vsInit} />.
          </li>
          <li>
            Against the hand-written brain, same maps: margin <Diff v={tallow.vsScripted} />.{" "}
            {tallow.vsScripted.ci[1] < 0
              ? "Tallow beats the Keeper but is still behind the hand-written brain."
              : "The interval includes zero or favours Tallow."}
          </li>
          {tallow.failedCases.length > 0 && (
            <li>
              Not learned yet (no run passes): <span className="text-haze">{tallow.failedCases.join(", ")}</span>.
            </li>
          )}
        </ul>
        <p className="mt-5 text-xs text-paleeye/50">
          Source:{" "}
          <a className="underline underline-offset-4 hover:text-ember" href={repoFile("eval/results.json")}>
            eval/results.json
          </a>{" "}
          · method and limits:{" "}
          <a className="underline underline-offset-4 hover:text-ember" href={repoFile("docs/TRAINING.md")}>
            docs/TRAINING.md
          </a>
          . Not in the playable build yet.
        </p>
      </section>
    </main>
  );
}
