import { rename } from "node:fs/promises";

/** Codes Windows gives while another program holds the target open (Excel, a sync client, another save). */
export const LOCKED_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * Move `from` over `to`, which replaces `to` in one step. Windows refuses while another program holds `to`, often only
 * for a moment, so try again for about a second before giving up with the last error.
 */
export async function replaceFile(from: string, to: string, move: typeof rename = rename): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await move(from, to);
    } catch (err) {
      if (attempt >= 20 || !LOCKED_CODES.has((err as NodeJS.ErrnoException).code ?? "")) throw err;
      await new Promise((r) => setTimeout(r, 5 * attempt));
    }
  }
}
