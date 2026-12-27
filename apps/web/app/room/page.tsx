import type { Metadata } from "next";
import RoomGame from "@/components/play/RoomGame";

export const metadata: Metadata = {
  title: "Play with a friend · Lanternfall",
  description: "Two players, one night on Canal Walk, each in their own browser.",
};

export default function RoomPage() {
  return <RoomGame />;
}
