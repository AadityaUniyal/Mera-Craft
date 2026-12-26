import Link from "next/link";
import HeroScene from "@/components/HeroScene";
import { SITE, repoFile } from "@/lib/site";

const CAST = [
  {
    name: "Tallow",
    role: "Rival moth",
    brain: "PPO + self-play league, ranked on an Elo ladder of its own checkpoints",
    status: "First brain trained (behaviour cloning + PPO); plays in Race the Moth",
  },
  {
    name: "The Shades",
    role: "Hunting swarm",
    brain: "One shared brain per Shade, trained as a team with multi-agent PPO",
    status: "Team brain trained; beats the hand-written Shades on unseen maps; hunts in both modes",
  },
  {
    name: "Wick",
    role: "Lamplighter partner",
    brain: "Trained with a behaviour-cloned model of real players, then tested blind against people",
    status: "Planned, not trained yet",
  },
  {
    name: "The Warden",
    role: "Director",
    brain: "Matches you to a real, versioned checkpoint near your skill. Never edits weights or numbers",
    status: "Planned, not trained yet",
  },
];

export default function Home() {
  return (
    <main>
      <section className="relative h-[78vh] min-h-[480px] w-full overflow-hidden">
        <div className="absolute inset-0">
          <HeroScene />
        </div>
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-transparent via-transparent to-ink" />
        <div className="relative z-10 mx-auto flex h-full max-w-5xl flex-col justify-end px-6 pb-14">
          <span className="mb-4 w-fit rounded-full border border-ember/40 bg-ink/60 px-3 py-1 text-xs tracking-wide text-ember">
            {SITE.status}
          </span>
          <h1 className="font-display text-6xl font-semibold lowercase tracking-tight text-paleeye sm:text-7xl">
            {SITE.name.toLowerCase()}
            <span className="ml-3 align-middle text-2xl font-normal text-ember sm:text-3xl">{SITE.subtitle}</span>
          </h1>
          <p className="mt-4 max-w-xl text-lg text-paleeye/80">{SITE.tagline}</p>
          <div className="pointer-events-auto mt-8 flex flex-wrap gap-3">
            <Link
              href="/play/"
              className="rounded-full bg-ember px-6 py-3 font-semibold text-ink hover:brightness-110"
              title="Grey-box build: the AI is a scripted baseline, not a trained model yet"
            >
              Play the grey-box
            </Link>
            <a
              href={repoFile("GAME_PLAN.md")}
              className="rounded-full border border-paleeye/30 px-6 py-3 font-semibold text-paleeye hover:border-ember hover:text-ember"
            >
              Read the design
            </a>
            <Link
              href="/lab/"
              className="rounded-full border border-paleeye/30 px-6 py-3 font-semibold text-paleeye hover:border-ember hover:text-ember"
            >
              See the lab
            </Link>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-5xl px-6 py-16">
        <h2 className="font-display text-3xl text-paleeye">Who shares the market with you</h2>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {CAST.map((c) => (
            <article key={c.name} className="rounded-2xl border border-paleeye/10 bg-night/60 p-5">
              <h3 className="font-display text-xl text-ember">{c.name}</h3>
              <p className="text-sm uppercase tracking-wider text-tallow">{c.role}</p>
              <p className="mt-3 text-sm text-paleeye/75">{c.brain}</p>
              <p className="mt-4 text-xs text-paleeye/50">Status: {c.status}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-5xl px-6 pb-20">
        <div className="rounded-2xl border border-tallow/30 bg-teal/20 p-6">
          <h2 className="font-display text-2xl text-paleeye">The honesty rule</h2>
          <p className="mt-3 text-paleeye/80">
            The playable build runs two trained brains (Tallow in Race the Moth, and the Shades in both modes) and scripted brains for everyone else; trained agents are evaluated in the{" "}
            <Link className="text-ember underline underline-offset-4" href="/lab/">
              lab
            </Link>{" "}
            first. Every AI number on this site comes from a live forward pass in your browser or from a published
            evaluation file you can re-run. The previous version
            of this project did not meet that bar, and the{" "}
            <a className="text-ember underline underline-offset-4" href={repoFile("docs/AUDIT.md")}>
              audit
            </a>{" "}
            explains what was wrong and why it was removed.
          </p>
        </div>
      </section>

      <footer className="border-t border-paleeye/10 px-6 py-8 text-center text-sm text-paleeye/50">
        {SITE.name} · original game and code ·{" "}
        <a className="underline underline-offset-4 hover:text-ember" href={SITE.repoUrl}>
          source
        </a>
      </footer>
    </main>
  );
}
