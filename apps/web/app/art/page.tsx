import type { Metadata } from "next";
import LookLab from "@/components/art/LookLab";
import { SITE } from "@/lib/site";

export const metadata: Metadata = {
  title: `The look · ${SITE.name}`,
  description: "Lighting test for the vertical slice: tone mappers side by side, measured against the palette.",
};

export default function ArtPage() {
  return <LookLab />;
}
