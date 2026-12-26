import Link from "next/link";
import HeroScene from "@/components/HeroScene";
import { MANIFEST_BRAINS } from "@/lib/game/agents";
import { SITE, repoFile } from "@/lib/site";

const TALLOW = MANIFEST_BRAINS.find((b) => b.character === "tallow");
const SHADES = MANIFEST_BRAINS.find((b) => b.character === "shades");

interface CastCard {
  name: string;
  role: string;
  brain: string;
  /** A measured result, read from the shipped model manifest (written from the eval files). */
  measured?: string;
  status: string;
  href: string;
  linkText: string;
}

const CAST: CastCard[] = [
  {
    name: "Tallow",
    role: "Rival moth",
    brain: "Behaviour cloning, then PPO. Later a self-play league ranked on an Elo ladder of its own checkpoints",
    measured:
      TALLOW?.test.win_rate !== undefined
        ? `Beat a scripted Keeper on ${Math.round(TALLOW.test.win_rate * 100)}% of ${TALLOW.test.nights.toLocaleString("en")} unseen test maps`
        : undefined,
    status: "Trained; plays in Race the Moth and in the hero above",
    href: "/lab/#tallow",
    linkText: "Tallow's evaluation",
  },
  {
    name: "The Shades",
    role: "Hunting swarm",
    brain: "One brain shared by every Shade, trained as a team with PPO",
    measured:
      SHADES?.test.shade_reward && SHADES.test.scripted_shade_reward
        ? `${SHADES.test.shade_reward.heldout.toFixed(2)} Shade reward a night against unseen Keepers, against ${SHADES.test.scripted_shade_reward.heldout.toFixed(2)} for the hand-written Shades`
        : undefined,
    status: "Trained; hunt in both modes and in the hero above",
    href: "/lab/#shades",
    linkText: "The Shades' evaluation",
  },
  {
    name: "Wick",
    role: "Lamplighter partner",
    brain: "Follows typed commands, then trained with a model of real players as its partner, and tested blind against people",
    status: "Scripted for now; training planned for Weeks 9 and 10",
    href: "/lab/",
    linkText: "The lab",
  },
  {
    name: "The Warden",
    role: "Director",
    brain: "Matches you to a real, versioned checkpoint near your skill. Never edits weights or numbers",
    status: "Planned for Week 11",
    href: "/lab/",
    linkText: "The lab",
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
        <div className="pointer-events-none absolute inset-0 hidden bg-gradient-to-r from-ink/90 via-ink/30 to-transparent lg:block" />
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
            <Link href="/play/" className="rounded-full bg-ember px-6 py-3 font-semibold text-ink hover:brightness-110">
              Play a night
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
        <p className="mt-2 max-w-2xl text-paleeye/70">
          You are the Keeper. Everyone else is an AI. Each card says what its brain is today, and the numbers are read
          from the evaluation files behind the shipped models.
        </p>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {CAST.map((c) => (
            <article key={c.name} className="flex flex-col rounded-2xl border border-paleeye/10 bg-night/60 p-5">
              <h3 className="font-display text-xl text-ember">{c.name}</h3>
              <p className="text-sm uppercase tracking-wider text-tallow">{c.role}</p>
              <p className="mt-3 text-sm text-paleeye/75">{c.brain}</p>
              {c.measured && <p className="mt-3 text-sm text-paleeye">{c.measured}</p>}
              <p className="mt-4 text-xs text-paleeye/60">Status: {c.status}</p>
              <Link
                href={c.href}
                className="mt-auto pt-4 text-sm text-ember underline underline-offset-4 hover:brightness-110"
              >
                {c.linkText} <span aria-hidden>→</span>
              </Link>
            </article>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-5xl px-6 pb-20">
        <div className="rounded-2xl border border-tallow/30 bg-teal/20 p-6">
          <h2 className="font-display text-2xl text-paleeye">The honesty rule</h2>
          <p className="mt-3 text-paleeye/80">
            The hero at the top of this page is not a video: it is a real night, played now by the same trained Tallow
            and Shades that run in the game, against a scripted Keeper. Everyone else is still scripted, and trained agents
            are evaluated in the{" "}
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
