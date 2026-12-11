import type { Config } from "tailwindcss";

// Lanternfall palette (see GAME_PLAN.md §3.5).
const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        night: "#1B1838",
        ink: "#0D0B14",
        teal: "#1F5C63",
        moss: "#5A8F6A",
        ember: "#FFB347",
        kiln: "#FF7A3D",
        paleeye: "#E8E6FF",
        tallow: "#63E6D2",
        haze: "#E58FA0",
      },
      fontFamily: {
        display: ["var(--font-display)", "Georgia", "serif"],
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
      },
    },
  },
  plugins: [],
};
export default config;
