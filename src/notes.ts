import { AsyncLocalStorage } from "node:async_hooks";

/** Warnings for the answer of the tool call in progress, whatever code raised them (see withNotes). */
const notes = new AsyncLocalStorage<string[]>();

/** Add a warning to the answer of the tool call in progress. Outside a call (a plain function call in a test) it does nothing. */
export function noteForAnswer(text: string): void {
  const list = notes.getStore();
  if (list && !list.includes(text)) list.push(text);
}

/** Run one tool call and put the warnings it noted at the top of its answer, also when it fails. */
export async function withNotes<T extends { ok: boolean; text: string }>(fn: () => Promise<T>): Promise<{ ok: boolean; text: string }> {
  const list: string[] = [];
  let outcome: { ok: boolean; text: string };
  try {
    outcome = await notes.run(list, fn);
  } catch (err) {
    outcome = { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
  return list.length === 0 ? outcome : { ...outcome, text: [...list, "", outcome.text].join("\n") };
}
