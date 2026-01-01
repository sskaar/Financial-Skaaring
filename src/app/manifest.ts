import type { MetadataRoute } from "next";

// Web app manifest (docs/DESIGN.md §3 PWA row; CLAUDE.md Phase 0 bar:
// "app installs to a phone home screen"). Next.js auto-serves this at
// /manifest.webmanifest and injects the <link rel="manifest"> tag.
//
// Icons are flat-color placeholders — see public/icon-*.png. Real branding
// comes later (Phase 6, docs/DESIGN.md §13).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Household Budgeting",
    short_name: "Budgeting",
    description: "Private, phone-first household budgeting app.",
    start_url: "/",
    display: "standalone",
    background_color: "#faf7f4",
    theme_color: "#e8604c",
    icons: [
      {
        src: "/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-512-maskable.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
