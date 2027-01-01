import { inflateSync } from "node:zlib";

/**
 * The text lines of a pdfkit PDF, top to bottom, one string per baseline. Only for pdfkit's own output: objects written
 * as "n 0 obj ... endobj", Flate streams, Tm/Tf/TJ text, and fonts that are either embedded with a ToUnicode map or
 * built in (decoded as Windows-1252). Enough to compare where lines break; not a general PDF parser.
 */
export function pdfLines(pdf: Buffer): string[] {
  const src = pdf.toString("latin1");
  const objects = new Map<string, { dict: string; stream?: string }>();
  for (const m of src.matchAll(/(\d+) 0 obj\s*([\s\S]*?)\s*endobj/g)) {
    const [, id, body] = m as unknown as [string, string, string];
    const s = /^([\s\S]*?)\bstream\r?\n([\s\S]*?)\r?\nendstream/.exec(body);
    if (!s) {
      objects.set(id, { dict: body });
      continue;
    }
    const raw = Buffer.from(s[2]!, "latin1");
    objects.set(id, { dict: s[1]!, stream: (/\/FlateDecode/.test(s[1]!) ? inflateSync(raw) : raw).toString("latin1") });
  }

  // Resource name (/F1) -> decoder for its string bytes.
  const decoders = new Map<string, (hex: string) => string>();
  const winAnsi = new TextDecoder("windows-1252");
  for (const { dict } of objects.values()) {
    for (const [, name, ref] of dict.matchAll(/\/(F\d+) (\d+) 0 R/g) as unknown as [string, string, string][]) {
      const font = objects.get(ref)?.dict ?? "";
      const cmapRef = /\/ToUnicode (\d+) 0 R/.exec(font)?.[1];
      if (!cmapRef) {
        decoders.set(name, (hex) => winAnsi.decode(Buffer.from(hex, "hex")));
        continue;
      }
      const map = new Map<number, string>();
      const cmap = objects.get(cmapRef)!.stream!;
      const utf16 = (h: string) => Buffer.from(h, "hex").swap16().toString("utf16le");
      for (const [, block] of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g) as unknown as [string, string][]) {
        for (const [, lo, , dst] of block.matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*(\[[^\]]*\]|<[0-9a-f]+>)/gi) as unknown as string[][]) {
          const start = parseInt(lo!, 16);
          const targets = dst!.startsWith("[") ? [...dst!.matchAll(/<([0-9a-f]+)>/gi)].map((t) => t[1]!) : [dst!.slice(1, -1)];
          targets.forEach((t, i) => map.set(start + i, utf16(t)));
        }
      }
      for (const [, block] of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g) as unknown as [string, string][]) {
        for (const [, code, dst] of block.matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>/gi) as unknown as string[][]) map.set(parseInt(code!, 16), utf16(dst!));
      }
      decoders.set(name, (hex) => (hex.match(/..../g) ?? []).map((g) => map.get(parseInt(g, 16)) ?? "\uFFFD").join(""));
    }
  }

  // Runs of text by baseline. PDF y grows upwards, so each later page is moved 10000 points further down.
  const runs: { y: number; x: number; text: string }[] = [];
  let pageShift = 0;
  for (const { stream } of objects.values()) {
    if (!stream || !/\bBT\b/.test(stream)) continue;
    let font = "";
    let x = 0;
    let y = 0;
    for (const t of stream.matchAll(/([-\d.]+) ([-\d.]+) Tm|\/(F\d+) [\d.]+ Tf|(\[[^\]]*\]) TJ|<([0-9a-f]*)> Tj/gi)) {
      if (t[1] !== undefined) {
        x = Number(t[1]);
        y = Number(t[2]);
      } else if (t[3]) {
        font = t[3];
      } else {
        const hexes = t[4] ? [...t[4].matchAll(/<([0-9a-f]*)>/gi)].map((h) => h[1]!) : [t[5]!];
        const decode = decoders.get(font) ?? ((h: string) => h);
        runs.push({ y: Math.round(y) - pageShift, x, text: hexes.map(decode).join("") });
      }
    }
    pageShift += 10000;
  }

  // Top of the first page first. Runs within 2 points share a line: a bullet set at
  // 10 pt and its 10.5 pt text sit a fraction of a point apart.
  const lines: (typeof runs)[] = [];
  for (const r of runs.sort((a, b) => b.y - a.y)) {
    const last = lines.at(-1);
    if (last && Math.abs(last[0]!.y - r.y) <= 2) last.push(r);
    else lines.push([r]);
  }
  return lines.map((rs) => rs.sort((a, b) => a.x - b.x).map((r) => r.text).join(" ").replace(/\s+/g, " ").trim());
}
