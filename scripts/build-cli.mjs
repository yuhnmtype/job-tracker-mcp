// Bundles src/cli.ts and every dependency into one file, dist/cli.mjs, so another machine can run it with plain Node 22
// and no npm install. `node scripts/build-cli.mjs --check` builds to memory and fails if the committed file differs.
import { readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { build } from "esbuild";

/**
 * unicode-properties (used by pdfkit's fontkit) reads data.trie from beside its own file, which a one-file bundle does
 * not have. Its browser variant carries the same data inline as base64: load that one instead.
 * shortcut: pdfkit's sRGB ICC file is still read from disk, but only for PDF/A output, which this project never makes.
 */
const inlineTrie = {
  name: "inline-unicode-trie",
  setup(b) {
    b.onLoad({ filter: /unicode-properties[\\/]binaryTrie\.node\.js$/ }, async (args) => ({
      contents: await readFile(args.path.replace(/binaryTrie\.node\.js$/, "binaryTrie.browser.js"), "utf8"),
      resolveDir: dirname(args.path),
      loader: "js",
    }));
  },
};

const OUT = "dist/cli.mjs";
/**
 * src/cv/render/fonts.ts reads the two Liberation Sans .ttf files from assets/fonts at run time. In the bundle the same
 * module imports them instead, so esbuild's binary loader carries their bytes inside dist/cli.mjs.
 */
const inlineFonts = {
  name: "inline-fonts",
  setup(b) {
    b.onLoad({ filter: /src[\\/]cv[\\/]render[\\/]fonts\.ts$/ }, (args) => ({
      contents: [
        'import regular from "../../../assets/fonts/LiberationSans-Regular.ttf";',
        'import bold from "../../../assets/fonts/LiberationSans-Bold.ttf";',
        "export const REGULAR = Buffer.from(regular);",
        "export const BOLD = Buffer.from(bold);",
      ].join("\n"),
      resolveDir: dirname(args.path),
      loader: "ts",
    }));
  },
};

const FONT_NOTICE =
  "// Contains Liberation Sans Regular and Bold 2.1.5: Digitized data copyright (c) 2010 Google Corporation, with Reserved Font\n" +
  "// Arimo, Tinos and Cousine; copyright (c) 2012 Red Hat, Inc., with Reserved Font Name Liberation. Licensed under the SIL\n" +
  "// Open Font License 1.1: https://openfontlicense.org (full text in assets/fonts/LICENSE of the repository).\n";

const result = await build({
  entryPoints: ["src/cli.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  write: false,
  outfile: OUT,
  legalComments: "none",
  logLevel: "warning",
  plugins: [inlineTrie, inlineFonts],
  loader: { ".ttf": "binary" },
  // unzipper (under exceljs) requires the AWS SDK only inside Open.s3_v3, which nothing here calls.
  external: ["@aws-sdk/client-s3"],
  // Some bundled packages are CommonJS and call require() for Node built-ins; ESM has no require, so make one.
  banner: { js: FONT_NOTICE + 'import { createRequire as __jtCreateRequire } from "node:module"; const require = __jtCreateRequire(import.meta.url);' },
});
const fresh = result.outputFiles[0].text;

if (process.argv.includes("--check")) {
  const committed = await readFile(OUT, "utf8").catch(() => "");
  if (committed !== fresh) {
    console.error(`${OUT} differs from a fresh build of src/cli.ts. Run: npm run build:cli, and commit ${OUT}.`);
    process.exit(1);
  }
  console.log(`${OUT} matches a fresh build (${fresh.length} bytes).`);
} else {
  await writeFile(OUT, fresh);
  console.log(`Wrote ${OUT} (${fresh.length} bytes).`);
}
