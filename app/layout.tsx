import type { Metadata, Viewport } from "next";
import { brandMetadata } from "../brand/metadata";
import "./globals.css";
import "./kitchen.css";
import "./refinement.css";
import "./notebook.css";

export const metadata: Metadata = {
  title: "Homemade by Bekah",
  description: "Your recipes, baking plans, and kitchen sessions.",
  applicationName: "Homemade by Bekah",
  robots: { index: false, follow: false },
  icons: { icon: "/brand/hb-favicon.svg", apple: "/icon-180.png" },
  appleWebApp: { capable: true, title: "Homemade by Bekah", statusBarStyle: "default" },
};
export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [{ media: "(prefers-color-scheme: light)", color: brandMetadata.light }, { media: "(prefers-color-scheme: dark)", color: brandMetadata.dark }],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body className="hb">{children}</body></html>;
}
