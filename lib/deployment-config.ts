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

export function bakeryDeploymentEnv(env: Readonly<Record<string, string | undefined>> = process.env) {
  return env.VERCEL_ENV ?? env.BAKERY_DEPLOYMENT_ENV;
}

export function bakeryFeatureEnabled(feature: string, env: Readonly<Record<string, string | undefined>> = process.env) {
  const individual = env[`BAKERY_ENABLE_${feature}`];
  if (individual !== undefined) return individual === "1";
  return env.BAKERY_ENABLED_FEATURES?.split(",").some((name) => name.trim() === feature) ?? false;
}

export function previewSupabaseAllowed(env: Readonly<Record<string, string | undefined>>) {
  if (bakeryDeploymentEnv(env) !== "preview") return true;
  const host = canonicalProjectHost(env.NEXT_PUBLIC_SUPABASE_URL);
  return Boolean(host && host !== productionSupabaseHost &&
    host === canonicalProjectHost(env.BAKERY_PREVIEW_SUPABASE_ORIGIN));
}

export function automationSupabaseAllowed(env: Readonly<Record<string, string | undefined>>) {
  const mode = bakeryDeploymentEnv(env);
  const host = canonicalProjectHost(env.SUPABASE_URL);
  if (!host) return false;
  if (mode === "production") return host === productionSupabaseHost;
  return mode === "preview" && previewSupabaseAllowed({ ...env, NEXT_PUBLIC_SUPABASE_URL: env.SUPABASE_URL });
}
