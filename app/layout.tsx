import type { Metadata } from "next";
import { THEME_KEY, THEMES } from "@/lib/types";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agent Deck",
  description: "Run and watch your Claude Code agents",
};

// Applies the saved theme before the first paint, so a light theme doesn't flash dark.
const themeScript = `try{var t=localStorage.getItem(${JSON.stringify(THEME_KEY)});if(${JSON.stringify(THEMES.map((t) => t.id))}.indexOf(t)>=0)document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
