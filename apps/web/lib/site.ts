// Single source for name and links, so a rename is one edit (GAME_PLAN.md §1).
export const SITE = {
  name: "Lanternfall",
  subtitle: "Night Market",
  tagline: "Light the night market before the dark drinks it, with and against AI that learns from players.",
  repoUrl: "https://github.com/AadityaUniyal/Mera-Craft",
  status: "Playable grey-box · Week 3 of 14",
} as const;

export const repoFile = (path: string) => `${SITE.repoUrl}/blob/main/${path}`;
