import { createHash } from "node:crypto";
import type { BarcodeSource } from "./itemDrafts";

type SourceRow = { serverName?: unknown; databaseName?: unknown; databaseGuid?: unknown;
  itemId?: unknown; itemName?: unknown; barcode?: unknown; barcodeItemId?: unknown;
  unitId?: unknown; unitName?: unknown; totalRows?: unknown };

// Fixed server-owned SELECTs only. No browser value is interpolated into SQL.
export const ITEM_SOURCE_IDENTITY_SELECT = `SELECT CONVERT(nvarchar(128),SERVERPROPERTY('ServerName')) AS serverName,
  DB_NAME() AS databaseName, CONVERT(varchar(36),database_guid) AS databaseGuid
  FROM sys.database_recovery_status WHERE database_id=DB_ID()`;
export const ITEM_BARCODES_SELECT = `SELECT i.Item_No AS itemId, COALESCE(t.Trade_Name,i.Scientific_Name) AS itemName,
  b.Barcode AS barcode, b.Item_No AS barcodeItemId, u.Unit_No AS unitId, u.Unit_Type AS unitName,
  COUNT(*) OVER() AS totalRows
  FROM dbo.The_Items i FULL OUTER JOIN dbo.The_Barcode b ON b.Item_No=i.Item_No
  LEFT JOIN dbo.The_Units u ON u.Item_No=b.Item_No AND u.Unit_No=b.Unit_No
  LEFT JOIN dbo.The_Trade t ON t.Item_No=i.Item_No
  ORDER BY i.Item_No,b.Bar_No`;

export async function readItemBarcodeSource(fetcher: typeof fetch = fetch): Promise<BarcodeSource> {
  let sourceId: string | null = null;
  async function select(query: string) {
    const response = await fetcher("http://127.0.0.1:3001/api/query-readonly", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query }),
      cache: "no-store", signal: AbortSignal.timeout(20000), redirect: "error",
    });
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) throw new Error("Source unavailable");
    const data = await response.json();
    if (data.success !== true || !Array.isArray(data.rows)) throw new Error("Invalid source");
    return data.rows as SourceRow[];
  }
  function identity(rows: SourceRow[]) {
    const row = rows[0];
    if (rows.length !== 1 || !row || !row.serverName || !row.databaseName || !row.databaseGuid) throw new Error("Identity unavailable");
    return createHash("sha256").update(JSON.stringify([row.serverName, row.databaseName, row.databaseGuid])).digest("hex");
  }
  try {
    sourceId = identity(await select(ITEM_SOURCE_IDENTITY_SELECT));
    const raw = await select(ITEM_BARCODES_SELECT);
    if (identity(await select(ITEM_SOURCE_IDENTITY_SELECT)) !== sourceId) {
      sourceId = null;
      throw new Error("Source changed during read");
    }
    const incomplete = raw.length === 0 || raw.some(row => Number(row.totalRows) !== raw.length || row.itemId == null || !row.itemName || !row.unitName || typeof row.barcode !== "string" || !row.barcode);
    return { sourceId, complete: !incomplete, reasons: incomplete ? ["بيانات هوية أو باركود بعض الأصناف غير مكتملة"] : [],
      rows: raw.map(row => ({ barcode: typeof row.barcode === 'string' ? row.barcode : '',
        itemId: String(row.itemId ?? row.barcodeItemId ?? "UNKNOWN"), itemName: String(row.itemName ?? "UNKNOWN"),
        packagingLevel: String(row.unitName ?? "UNKNOWN"), source: "Almohaseb" as const })) };
  } catch {
    return { sourceId, complete: false, rows: [], reasons: ["Unable to determine duplicate status."] };
  }
}
