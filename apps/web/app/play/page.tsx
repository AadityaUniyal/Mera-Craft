import type { Metadata } from "next";
import PlayGame from "@/components/play/PlayGame";

export const metadata: Metadata = {
  title: "Play · Lanternfall",
  description: "One night in the market: race Tallow or light lanterns with Wick.",
};

export default function PlayPage() {
  return <PlayGame />;
}
