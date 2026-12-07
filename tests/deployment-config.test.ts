import { expect, it } from "vitest";
import { previewSupabaseAllowed } from "../lib/deployment-config";

it("keeps Preview disconnected unless its Supabase project explicitly matches staging", () => {
  const preview = { VERCEL_ENV: "preview", NEXT_PUBLIC_SUPABASE_URL: "https://stagingexample.supabase.co" };
  expect(previewSupabaseAllowed(preview)).toBe(false);
  expect(previewSupabaseAllowed({ ...preview, BAKERY_PREVIEW_SUPABASE_ORIGIN: "https://anotherproject.supabase.co" })).toBe(false);
  expect(previewSupabaseAllowed({ ...preview, BAKERY_PREVIEW_SUPABASE_ORIGIN: preview.NEXT_PUBLIC_SUPABASE_URL })).toBe(true);
  const productionUrl = "https://zzvcpamwsoyfcimrevgf.supabase.co";
  expect(previewSupabaseAllowed({ ...preview, NEXT_PUBLIC_SUPABASE_URL: productionUrl, BAKERY_PREVIEW_SUPABASE_ORIGIN: productionUrl })).toBe(false);
  expect(previewSupabaseAllowed({ VERCEL_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: productionUrl })).toBe(true);
});
