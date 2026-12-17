import { GoogleAuth } from "google-auth-library";
import { quoteTab, type Grid, type SheetsPort } from "./port.ts";

const BASE = "https://sheets.googleapis.com/v4/spreadsheets";
const SCOPES = ["https://www.googleapis.com/auth/spreadsheets"];

interface SheetMeta {
  sheets?: { properties?: { sheetId?: number; title?: string } }[];
}

/** SheetsPort backed by the Google Sheets REST API (service account or ADC). */
export class GoogleSheetsPort implements SheetsPort {
  private readonly auth = new GoogleAuth({ scopes: SCOPES });
  private sheetIds = new Map<string, number>();

  constructor(private readonly spreadsheetId: string) {}

  private async request<T>(
    url: string,
    opts: { method?: "GET" | "POST" | "PUT"; params?: Record<string, string>; data?: unknown } = {}
  ): Promise<T> {
    const client = await this.auth.getClient();
    try {
      const res = await client.request<T>({
        url,
        method: opts.method ?? "GET",
        params: opts.params,
        data: opts.data,
      });
      return res.data;
    } catch (err) {
      throw await this.explain(err);
    }
  }

  private async explain(err: unknown): Promise<Error> {
    const e = err as { response?: { status?: number; data?: { error?: { message?: string } } }; message?: string };
    const status = e.response?.status;
    const detail = e.response?.data?.error?.message ?? e.message ?? String(err);
    if (status === 403 || status === 404) {
      let who = "the service account";
      try {
        const creds = await this.auth.getCredentials();
        if (creds.client_email) who = creds.client_email;
      } catch {
        // ignore: keep the generic wording
      }
      return new Error(
        `Google Sheets returned ${status}: ${detail}. Share the sheet with ${who} as Editor, and check SHEET_ID.`
      );
    }
    return new Error(`Google Sheets request failed${status ? ` (${status})` : ""}: ${detail}`);
  }

  private async sheetId(tab: string): Promise<number> {
    const cached = this.sheetIds.get(tab);
    if (cached !== undefined) return cached;
    const meta = await this.request<SheetMeta>(`${BASE}/${this.spreadsheetId}`, {
      params: { fields: "sheets.properties(sheetId,title)" },
    });
    for (const s of meta.sheets ?? []) {
      const p = s.properties;
      if (p?.title !== undefined && p.sheetId !== undefined) this.sheetIds.set(p.title, p.sheetId);
    }
    const id = this.sheetIds.get(tab);
    if (id === undefined) {
      const known = [...this.sheetIds.keys()].join(", ") || "none";
      throw new Error(`Tab "${tab}" not found in the spreadsheet. Tabs found: ${known}.`);
    }
    return id;
  }

  async getValues(tab: string, opts: { formulas?: boolean } = {}): Promise<Grid> {
    const range = encodeURIComponent(quoteTab(tab));
    const data = await this.request<{ values?: unknown[][] }>(`${BASE}/${this.spreadsheetId}/values/${range}`, {
      params: {
        valueRenderOption: opts.formulas ? "FORMULA" : "FORMATTED_VALUE",
        majorDimension: "ROWS",
      },
    });
    return (data.values ?? []).map((row) => row.map((c) => String(c ?? "")));
  }

  async insertRowAfter(tab: string, afterRow: number): Promise<void> {
    const sheetId = await this.sheetId(tab);
    await this.request(`${BASE}/${this.spreadsheetId}:batchUpdate`, {
      method: "POST",
      data: {
        requests: [
          {
            insertDimension: {
              range: { sheetId, dimension: "ROWS", startIndex: afterRow, endIndex: afterRow + 1 },
              inheritFromBefore: true,
            },
          },
        ],
      },
    });
  }

  async deleteRow(tab: string, row: number): Promise<void> {
    const sheetId = await this.sheetId(tab);
    await this.request(`${BASE}/${this.spreadsheetId}:batchUpdate`, {
      method: "POST",
      data: {
        requests: [{ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: row - 1, endIndex: row } } }],
      },
    });
  }

  async updateRange(tab: string, startCell: string, values: Grid): Promise<void> {
    const range = encodeURIComponent(`${quoteTab(tab)}!${startCell}`);
    await this.request(`${BASE}/${this.spreadsheetId}/values/${range}`, {
      method: "PUT",
      params: { valueInputOption: "USER_ENTERED" },
      data: { majorDimension: "ROWS", values },
    });
  }
}
