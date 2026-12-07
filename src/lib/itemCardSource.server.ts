import { createHash } from "node:crypto";
import { ITEM_SOURCE_IDENTITY_SELECT } from "./itemDraftSource.server";
import { draftError } from "./itemDraftStore.server";
import { normalizeItemName } from "./itemDrafts";

type Row = Record<string, string | number | boolean | null>;
const queries = {
  items: `SELECT i.Item_No AS itemId,i.Scientific_Name AS scientificName,i.Type_validity AS expiryTracked,
    i.Redial AS reorderPoint,i.Show_menu AS hideFromLists,i.FormPackaging_No AS formPackagingId,i.Group_No AS groupId,
    i.Item_Status AS itemStatus,i.Quntity_Rounded AS quantityRounded,i.PicPath AS imagePath,COUNT(*) OVER() AS totalRows FROM dbo.The_Items i ORDER BY i.Item_No`,
  trades: `SELECT Trade_No AS tradeId,Item_No AS itemId,Trade_Name AS tradeName,COUNT(*) OVER() AS totalRows FROM dbo.The_Trade ORDER BY Trade_No`,
  units: `SELECT Unit_No AS unitId,Item_No AS itemId,Unit_Type AS unitName,Unit_Quantity AS quantity,
    Unit_OldQuantity AS factor,Unit_Inverted AS inverted,Default_Unit AS isDefault,COUNT(*) OVER() AS totalRows FROM dbo.The_Units ORDER BY Unit_No`,
  barcodes: `SELECT Bar_No AS barcodeId,Item_No AS itemId,Unit_No AS unitId,Barcode AS barcode,COUNT(*) OVER() AS totalRows FROM dbo.The_Barcode ORDER BY Bar_No`,
  prices: `SELECT s.Item_No AS itemId,c.ItemDetails_No AS stockId,c.Charge_No AS chargeId,c.Charge_Value AS value,
    c.Charge_Value2 AS value2,c.Charge_Rate AS rate,c.Default_Charge AS isDefault,COUNT(*) OVER() AS totalRows
    FROM dbo.the_Charge c JOIN dbo.The_ItemDetails s ON s.ItemDetails_No=c.ItemDetails_No ORDER BY c.Charge_No`,
  groups: `SELECT Group_No AS id,Group_Name AS name,Show_menu AS hidden,COUNT(*) OVER() AS totalRows FROM dbo.The_Group ORDER BY Group_No`,
  forms: `SELECT FormPackaging_No AS id,FormPackaging_Name AS name,Show_menu AS hidden,COUNT(*) OVER() AS totalRows FROM dbo.The_FormPackaging ORDER BY FormPackaging_No`,
};
export async function selectItemCardRows(query: string): Promise<Row[]> {
  const response = await fetch("http://127.0.0.1:3001/api/query-readonly", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(20000), redirect: "error", cache: "no-store",
  });
  if (!response.ok) throw draftError("ITEM_SOURCE_UNAVAILABLE", "تعذر الاتصال بالمحاسب؛ يمكنك حفظ مسودة دون اتصال", 503);
  const result = await response.json();
  if (result.success !== true || !Array.isArray(result.rows)) throw draftError("ITEM_SOURCE_UNAVAILABLE", "تعذر قراءة بيانات بطاقة الصنف", 503);
  return result.rows;
}
type Catalog = { sourceId: string; databaseName?: string; tables: { [K in keyof typeof queries]: Row[] } };
let cached: { expires: number; catalog: Catalog } | undefined;
export async function readItemCardCatalog(refresh = false): Promise<Catalog> {
  return (async () => {
    const before = await selectItemCardRows(ITEM_SOURCE_IDENTITY_SELECT);
    if (before.length !== 1 || !before[0]?.['databaseGuid']) throw new Error("Source identity unavailable");
    const identity = before[0]!;
    const sourceId = createHash('sha256').update(JSON.stringify([identity['serverName'], identity['databaseName'], identity['databaseGuid']])).digest('hex');
    if (!refresh && cached && cached.expires > Date.now() && cached.catalog.sourceId === sourceId) return cached.catalog;
    const columns = await selectItemCardRows("SELECT name FROM sys.columns WHERE object_id=OBJECT_ID('dbo.The_Items') AND name='PicPath'");
    const tables = {} as Catalog['tables'];
    // Sequential bounded SELECTs reuse the Connector, without SQL from browser input.
    for (const key of Object.keys(queries) as (keyof typeof queries)[]) {
      const query = key === 'items' && columns.length === 0
        ? queries.items.replace('i.PicPath AS imagePath', 'CAST(NULL AS nvarchar(1)) AS imagePath') : queries[key];
      const rows = await selectItemCardRows(query);
      if (rows.some(row => Number(row['totalRows']) !== rows.length)) throw draftError("ITEM_SOURCE_INCOMPLETE", "بيانات المحاسب غير مكتملة؛ لا يمكن تأكيد نتائج البحث", 503);
      tables[key] = rows;
    }
    const after = await selectItemCardRows(ITEM_SOURCE_IDENTITY_SELECT);
    if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error("Source changed during read");
    const catalog = { sourceId, databaseName: String(identity['databaseName']), tables };
    cached = { expires: Date.now() + 30000, catalog };
    return catalog;
  })().catch(error => { cached = undefined; throw error; });
}
export function searchItemCards(catalog: Catalog, query: string, page = 1, codeOnly = false, barcodeOnly = false) {
  const term = normalizeItemName(query);
  const { items, trades, barcodes } = catalog.tables;
  const group = (rows: Row[]) => {
    const index = new Map<Row[string], Row[]>();
    for (const row of rows) { const key = row['itemId'] ?? null; const bucket = index.get(key) || []; bucket.push(row); index.set(key, bucket); }
    return index;
  };
  const tradeIndex = group(trades), barcodeIndex = group(barcodes);
  const matches = items.flatMap(item => {
    const names = tradeIndex.get(item['itemId'] ?? null) || [];
    const bars = barcodeIndex.get(item['itemId'] ?? null) || [];
    const tradeCodes = names.map(t => String(t['tradeId'] ?? '')).filter(Boolean);
    const exactBarcode = bars.some(b => String(b['barcode'] ?? '') === query.trim());
    const exactTradeCode = tradeCodes.some(code => normalizeItemName(code) === term);
    const exactCode = barcodeOnly ? exactBarcode : exactTradeCode || exactBarcode;
    const tradeName = String(names.find(t => normalizeItemName(String(t['tradeName'] ?? '')) === term)?.['tradeName'] ?? names[0]?.['tradeName'] ?? '');
    const nameExact = !!term && names.some(t => normalizeItemName(String(t['tradeName'] ?? '')) === term);
    const text = term.length >= 2 && (normalizeItemName(String(item['scientificName'] ?? '')).includes(term) || names.some(t => normalizeItemName(String(t['tradeName'] ?? '')).includes(term)));
    if (!term || (codeOnly ? !exactCode : !text)) return [];
    return [{ itemId: item['itemId'], tradeName: tradeName || null, scientificName: item['scientificName'] == null ? null : String(item['scientificName']),
      tradeCodes, barcodes: bars.map(b => String(b['barcode'] ?? '')).filter(Boolean), exact: exactCode, nameExact }];
  }).sort((a,b) => Number(b.exact) - Number(a.exact) || Number(b.nameExact) - Number(a.nameExact) || Number(a.itemId) - Number(b.itemId));
  return { rows: matches.slice((page - 1) * 30, page * 30), total: matches.length, page, pageSize: 30, sourceId: catalog.sourceId };
}
export function itemCardDetails(catalog: Catalog, id: string) {
  const item = catalog.tables.items.find(row => String(row['itemId']) === id);
  if (!item) throw draftError("ITEM_NOT_FOUND", "الصنف غير موجود", 404);
  return { item, sourceId: catalog.sourceId, trades: catalog.tables.trades.filter(r => r['itemId'] === item['itemId']),
    units: catalog.tables.units.filter(r => r['itemId'] === item['itemId']), barcodes: catalog.tables.barcodes.filter(r => r['itemId'] === item['itemId']),
    prices: catalog.tables.prices.filter(r => r['itemId'] === item['itemId']) };
}
