import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { currentSettings } from "@/lib/server/settings";
import { themeOf } from "@/lib/settings";
import "./globals.css";

/** Hanken Grotesk (SIL OFL, fonts/HankenGrotesk-OFL.txt), self-hosted: no network at build or run time. */
const hanken = localFont({
  src: "./fonts/HankenGrotesk-Variable.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  variable: "--font-hanken",
});

/** Lets the browser paint a dark canvas before the stylesheet arrives (globals.css decides the theme). */
export const viewport: Viewport = { colorScheme: "light dark" };

export const metadata: Metadata = {
  title: "PLG Super-Librarian",
  description: "Answers PLG officers' questions",
};

/** The officer's Light/Dark choice (the settings cookie copy, #123) is rendered on <html data-theme> (no flash);
 * System, or signed out, CSS follows the OS. Their colour scheme (#125) on <html data-color-scheme>: Orange signed out. */
export default async function RootLayout({ children }: { children: ReactNode }) {
  const settings = await currentSettings();
  return (
    <html lang="en" className={hanken.variable} data-theme={themeOf(settings)} data-color-scheme={settings.color_scheme}>
      <body>{children}</body>
    </html>
  );
}
