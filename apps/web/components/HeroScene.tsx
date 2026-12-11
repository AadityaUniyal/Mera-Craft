"use client";

import dynamic from "next/dynamic";

// WebGL is client-only; render a flat night-sky block until it loads.
const IsleScene = dynamic(() => import("./IsleScene"), {
  ssr: false,
  loading: () => <div className="h-full w-full bg-night" aria-hidden />,
});

export default function HeroScene() {
  return <IsleScene />;
}
