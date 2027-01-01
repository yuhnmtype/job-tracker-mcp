import { readFileSync } from "node:fs";

/**
 * Liberation Sans Regular and Bold 2.1.5 (SIL Open Font License 1.1, see assets/fonts/LICENSE), metric-compatible with
 * Helvetica and Arial, so lines break where they did with the built-in Helvetica. pdfkit embeds a subset of each.
 * scripts/build-cli.mjs swaps this module for one that carries the same bytes inline, so dist/cli.mjs needs no files.
 */
const load = (file: string): Buffer => readFileSync(new URL(`../../../assets/fonts/${file}`, import.meta.url));

export const REGULAR = load("LiberationSans-Regular.ttf");
export const BOLD = load("LiberationSans-Bold.ttf");
