import type { NextConfig } from "next";
import { previewSupabaseAllowed } from "./lib/deployment-config";

const config: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  // Keep the public shell available, but never embed inherited production
  // credentials in a Preview bundle without an explicit staging match.
  ...(!previewSupabaseAllowed(process.env) && {
    env: { NEXT_PUBLIC_SUPABASE_URL: "", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "" },
  }),
  async headers() {
    return [{ source: "/:path*", headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "X-Frame-Options", value: "DENY" },
    ] }];
  },
};

export default config;
