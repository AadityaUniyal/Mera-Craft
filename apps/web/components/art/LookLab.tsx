"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useState } from "react";
import {
  CHOSEN_TONE_MAPPER,
  GRADES,
  PALETTE,
  PHASES,
  PROBE_COLORS,
  PROBE_INTENSITIES,
  TONE_MAPPERS,
  TONE_MAPPER_LABEL,
  summarize,
  type Phase,
  type ProbeSample,
  type ToneMapperId,
} from "@/lib/art/look";
import { repoFile } from "@/lib/site";

const Diorama = dynamic(() => import("./Diorama"), { ssr: false, loading: () => <div className="h-full w-full bg-night" /> });

function Chooser<T extends string>({ value, options, label, onChange }: { value: T; options: readonly T[]; label: (o: T) => string; onChange: (o: T) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={o}
          onClick={() => onChange(o)}
          className={`rounded-full border px-3 py-1 text-sm ${value === o ? "border-ember text-ember" : "border-paleeye/20 text-paleeye/80"}`}
        >
          {label(o)}
        </button>
      ))}
    </div>
  );
}

const rgb = (c: [number, number, number]) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;

export default function LookLab() {
  const [left, setLeft] = useState<ToneMapperId>(CHOSEN_TONE_MAPPER);
  const [right, setRight] = useState<ToneMapperId>("aces");
  const [phase, setPhase] = useState<Phase>("violet");
  const [bloom, setBloom] = useState(true);
  const [probe, setProbe] = useState<Record<ToneMapperId, ProbeSample[]> | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

  useEffect(() => {
    import("./hueProbe")
      .then((m) => setProbe(m.runHueProbe()))
      .catch((e: unknown) => setProbeError(e instanceof Error ? e.message : String(e)));
  }, []);

  return (
    <main className="mx-auto max-w-6xl px-4 py-10 text-paleeye">
      <Link href="/" className="text-sm text-paleeye/60 hover:text-paleeye">
        ← Lanternfall
      </Link>
      <h1 className="mt-4 font-display text-5xl">The look</h1>
      <p className="mt-3 max-w-3xl text-paleeye/75">
        A lighting test for the vertical slice: a corner of Canal Walk with the Keeper, Wick, Tallow and two Shades as
        primitive blockouts. The same scene renders under two tone mappers side by side. Lanterns are the only real
        light; only values brighter than white bloom.
      </p>

      <div className="mt-6 grid gap-4 rounded-3xl border border-paleeye/10 bg-ink/40 p-4 sm:grid-cols-3">
        <div>
          <div className="mb-2 text-xs uppercase tracking-widest text-paleeye/50">Left</div>
          <Chooser value={left} options={TONE_MAPPERS} label={(o) => TONE_MAPPER_LABEL[o]} onChange={setLeft} />
        </div>
        <div>
          <div className="mb-2 text-xs uppercase tracking-widest text-paleeye/50">Right</div>
          <Chooser value={right} options={TONE_MAPPERS} label={(o) => TONE_MAPPER_LABEL[o]} onChange={setRight} />
        </div>
        <div>
          <div className="mb-2 text-xs uppercase tracking-widest text-paleeye/50">Night phase</div>
          <Chooser value={phase} options={PHASES} label={(o) => GRADES[o].label} onChange={setPhase} />
          <label className="mt-3 flex items-center gap-2 text-sm text-paleeye/80">
            <input type="checkbox" className="accent-ember" checked={bloom} onChange={(e) => setBloom(e.target.checked)} />
            Selective bloom
          </label>
        </div>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        {[left, right].map((tm, i) => (
          <figure key={i} className="overflow-hidden rounded-3xl border border-paleeye/10">
            <div className="aspect-[4/3] w-full">
              <Diorama toneMapper={tm} phase={phase} bloom={bloom} />
            </div>
            <figcaption className="bg-ink/60 px-4 py-2 text-sm">
              {TONE_MAPPER_LABEL[tm]} · {GRADES[phase].label}
              {tm === CHOSEN_TONE_MAPPER && <span className="ml-2 text-ember">chosen</span>}
            </figcaption>
          </figure>
        ))}
      </div>

      <section className="mt-10">
        <h2 className="font-display text-3xl">What each tone mapper does to the palette</h2>
        <p className="mt-2 max-w-3xl text-sm text-paleeye/70">
          Measured now, in your browser: each palette colour is drawn at emissive strength{" "}
          {PROBE_INTENSITIES.join(", ")} (1 is a lit surface, 8 a bulb at full light) through three.js&apos;s tone
          mapping, and the pixel is read back. Hue shift is the change of hue in degrees (lower keeps the palette);
          clipped means the colour turned white.
        </p>
        {probeError && <p className="mt-4 text-kiln">The probe could not run here: {probeError}</p>}
        {!probe && !probeError && <p className="mt-4 text-paleeye/60">Measuring…</p>}
        {probe && (
          <>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-sm" data-testid="probe-summary">
                <thead className="text-xs uppercase tracking-widest text-paleeye/50">
                  <tr>
                    <th className="py-2">Tone mapper</th>
                    <th>Mean hue shift</th>
                    <th>Warm lantern colours</th>
                    <th>Saturation kept</th>
                    <th>Clipped to white</th>
                  </tr>
                </thead>
                <tbody>
                  {TONE_MAPPERS.map((tm) => {
                    const s = summarize(probe[tm]);
                    return (
                      <tr key={tm} className="border-t border-paleeye/10" data-tm={tm}>
                        <td className="py-2">{TONE_MAPPER_LABEL[tm]}</td>
                        <td data-k="hue">{s.meanHueShift.toFixed(1)}°</td>
                        <td data-k="warm">{s.warmHueShift.toFixed(1)}°</td>
                        <td data-k="sat">{Math.round(s.meanSatRatio * 100)}%</td>
                        <td data-k="clip">{Math.round(s.clippedToWhite * 100)}%</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="mt-6 grid gap-6 md:grid-cols-3">
              {TONE_MAPPERS.map((tm) => (
                <div key={tm}>
                  <div className="text-sm text-paleeye/80">{TONE_MAPPER_LABEL[tm]}</div>
                  <div className="mt-2 grid gap-1" style={{ gridTemplateColumns: `5rem repeat(${PROBE_INTENSITIES.length + 1}, 1fr)` }}>
                    <span />
                    <span className="text-center text-[10px] text-paleeye/50">source</span>
                    {PROBE_INTENSITIES.map((k) => (
                      <span key={k} className="text-center text-[10px] text-paleeye/50">
                        ×{k}
                      </span>
                    ))}
                    {PROBE_COLORS.map((c) => (
                      <div key={c} className="contents">
                        <span className="text-xs text-paleeye/60">{c}</span>
                        <span className="h-6 rounded" style={{ background: PALETTE[c] }} />
                        {probe[tm]
                          .filter((s) => s.color === c)
                          .map((s) => (
                            <span key={s.intensity} className="h-6 rounded" style={{ background: rgb(s.out) }} title={rgb(s.out)} />
                          ))}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </section>

      <p className="mt-10 text-sm text-paleeye/60">
        The decision and the character sheets are in{" "}
        <a className="underline" href={repoFile("docs/ART_DIRECTION.md")}>
          docs/ART_DIRECTION.md
        </a>
        .
      </p>
    </main>
  );
}
