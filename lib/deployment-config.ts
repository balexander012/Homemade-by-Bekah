// Public project host. Explicitly disallow it even if a Preview override is
// accidentally pointed at the production URL.
const productionSupabaseHost = "zzvcpamwsoyfcimrevgf.supabase.co";

function canonicalProjectHost(value: string | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && url.href === url.origin + "/" &&
        /^[a-z0-9]+\.supabase\.co$/.test(url.hostname) && !url.port) return url.hostname;
  } catch {
    return null;
  }
  return null;
}

export function previewSupabaseAllowed(env: Readonly<Record<string, string | undefined>>) {
  if (env.VERCEL_ENV !== "preview") return true;
  const host = canonicalProjectHost(env.NEXT_PUBLIC_SUPABASE_URL);
  return Boolean(host && host !== productionSupabaseHost &&
    host === canonicalProjectHost(env.BAKERY_PREVIEW_SUPABASE_ORIGIN));
}
