// Client bundle for TapOne.
//
// Same canonical Bun.build() configuration as @hatch/space-sdk/build
// (entrypoint, outdir, NODE_ENV define, asset naming, tailwind
// plugin), with ONE difference: `splitting: true` (owner order
// 2026-12-16, speed fix #21). Without splitting, Bun inlines every
// dynamic import into a single bundle, so the lazy Admin / Promoter
// Panel code was still downloaded and parsed by every visitor.
// With splitting, Admin and Promoter Panel become separate chunks
// that load only when their route opens. Look is unchanged.

import { cp, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import tailwindPlugin from "bun-plugin-tailwind";

const ENTRY = "./client/index.html";
const OUTDIR = "./client/dist";
const PDFJS_ASSET_ROOT = "./assets/pdfjs/";

if (process.env.HATCH_SPACES_BUILD_DRIVER !== "1") {
  console.error(
    "Client build runs through the deploy pipeline: " +
      "HATCH_SPACES_BUILD_DRIVER=1 bun run build:client",
  );
  process.exit(1);
}
if (typeof Bun === "undefined" || typeof Bun.build !== "function") {
  throw new Error("build.mjs must run under Bun");
}

await rm(OUTDIR, { force: true, recursive: true });
const adopted = Number(process.env.HATCH_SPACE_CLIENT_PLATFORM_VERSION);
const platformVersion =
  Number.isInteger(adopted) && adopted > 0
    ? adopted
    : await readFile("./space.json", "utf8")
        .then((text) => JSON.parse(text).platformVersion)
        .catch(() => undefined);

const result = await Bun.build({
  entrypoints: [ENTRY],
  outdir: OUTDIR,
  minify: true,
  splitting: true,
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __HATCH_SPACE_PLATFORM_VERSION__: JSON.stringify(
      typeof platformVersion === "number" ? platformVersion : 0,
    ),
  },
  naming: {
    asset: "assets/[name]-[hash].[ext]",
    chunk: "assets/[name]-[hash].[ext]",
    entry: "[name].[ext]",
  },
  plugins: [tailwindPlugin],
});
if (!result.success) {
  for (const log of result.logs) {
    console.error(log);
  }
  throw new Error("client build failed; see logged diagnostics");
}

// Bun emits imported-asset URLs as bare `./<name>-<hash>.<ext>`
// without the `assets/` prefix; re-prefix them (same fix as the SDK
// bundler — chunk refs already carry `assets/` and are untouched).
const assetFiles = result.outputs
  .filter((output) => output.kind === "asset")
  .map((output) => basename(output.path));
let needsPdfjsAssets = false;
for (const output of result.outputs) {
  if (!/\.(js|css|html)$/.test(output.path)) {
    continue;
  }
  let text = await output.text();
  needsPdfjsAssets ||= text.includes(PDFJS_ASSET_ROOT);
  let changed = false;
  for (const name of assetFiles) {
    const bare = `./${name}`;
    if (text.includes(bare)) {
      text = text.split(bare).join(`./assets/${name}`);
      changed = true;
    }
  }
  if (changed) {
    await Bun.write(output.path, text);
  }
}
if (needsPdfjsAssets) {
  await cp(join(import.meta.dir, "pdfjs-assets"), join(OUTDIR, "assets", "pdfjs"), {
    recursive: true,
  }).catch(() => undefined);
}
