import type { MetadataRoute } from "next";
import { brandMetadata } from "../brand/metadata";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/", name: "Homemade by Bekah", short_name: "Homemade by Bekah",
    start_url: "/", display: "standalone", background_color: brandMetadata.light,
    theme_color: brandMetadata.accent, icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
