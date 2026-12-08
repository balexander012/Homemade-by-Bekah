import { build } from "esbuild";
import { copyFile, readFile } from "node:fs/promises";

const lock = JSON.parse(await readFile(new URL("../package-lock.json", import.meta.url), "utf8"));
const npmPackages = ["@supabase/supabase-js", "zod", "web-push"];
const versions = new Map(npmPackages.map((name) => [name, lock.packages[`node_modules/${name}`].version]));

await build({
  entryPoints: ["supabase/functions/bakery-automation/index.ts"],
  outfile: ".supabase-edge/supabase/functions/bakery-automation/index.ts",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "es2022",
  // Use Deno's npm resolver for the same versions used by the app.
  plugins: [{
    name: "supabase-edge-npm",
    setup(builder) {
      builder.onResolve({ filter: /^(?:@supabase\/supabase-js|zod|web-push)$/ }, ({ path }) => ({
        path: `npm:${path}@${versions.get(path)}`,
        external: true,
      }));
    },
  }],
  banner: { js: 'import process from "node:process"; import { Buffer } from "node:buffer";' },
});
await copyFile("supabase/config.toml", ".supabase-edge/supabase/config.toml");
