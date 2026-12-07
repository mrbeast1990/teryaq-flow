import { ZodError } from "zod";
import { draftInputSchema, MUHASIB_ITEM_WRITES_ENABLED, normalizeItemName, UNVERIFIED_ITEM_SOURCE, type BarcodeSource } from "./itemDrafts";
import { createItemDraftStore, draftError } from "./itemDraftStore.server";
import { readItemBarcodeSource } from "./itemDraftSource.server";
import { readItemCardCatalog, searchItemCards, itemCardDetails } from "./itemCardSource.server";

async function readBody(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) throw draftError("CONTENT_TYPE", "طلب JSON مطلوب", 415);
  const origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== new URL(request.url).host || request.headers.get("sec-fetch-site") === "cross-site")
    throw draftError("ORIGIN", "مصدر الطلب غير مسموح", 403);
  const reader = request.body?.getReader();
  if (!reader) throw draftError("BODY", "الطلب فارغ");
  const chunks: Uint8Array[] = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    size += value.length;
    if (size > 450000) { await reader.cancel(); throw draftError("TOO_LARGE", "الطلب كبير جدًا", 413); }
    chunks.push(value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw draftError("JSON", "بيانات غير صالحة"); }
}
export function createItemDraftHandler(store = createItemDraftStore(), source: () => Promise<BarcodeSource> = readItemBarcodeSource) {
  return async (request: Request) => {
    const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
    try {
      const action = new URL(request.url).searchParams.get("action") || "list";
      if (action === "publish" || action === "muhasib-save") return json({ success: false, code: "MUHASIB_WRITES_DISABLED", message: 'الحفظ الفعلي معطل: آلية إنشاء الصنف وهوية قاعدة اختبار معتمدة غير مثبتتين' }, 423);
      if (request.method === 'GET' && action === 'capabilities') {
        try {
          const catalog = await readItemCardCatalog(true);
          return json({success:true,sourceId:catalog.sourceId,databaseName:catalog.databaseName,itemWriteEnabled:false,reason:'الحفظ العام معطل؛ الإضافة المحلية المحدودة تتطلب تفويض الإدارة وتحقق هوية القاعدة عند الحفظ'});
        } catch { return json({success:true,sourceId:null,databaseName:null,itemWriteEnabled:false,reason:'تعذر إثبات قاعدة البيانات النشطة؛ الحفظ الفعلي معطل'}); }
      }
      if (request.method === 'GET' && ['search','card','options'].includes(action)) {
        const params = new URL(request.url).searchParams;
        const catalog = await readItemCardCatalog(params.get('refresh') === '1');
        if (action === 'search') return json({ success: true, ...searchItemCards(catalog, (params.get('q') || '').slice(0, 100), Math.max(1, Number(params.get('page')) || 1), params.get('mode') === 'code' || params.get('mode') === 'barcode', params.get('mode') === 'barcode') });
        if (action === 'card') return json({ success: true, ...itemCardDetails(catalog, params.get('id') || '') });
        return json({ success: true, sourceId: catalog.sourceId, groups: catalog.tables.groups, forms: catalog.tables.forms,
          units: [...new Set(catalog.tables.units.map(row => row['unitName']).filter(Boolean))], connected: true });
      }
      if (request.method === "GET" && action === "list") {
        const current = await source();
        const drafts = await store.list(current);
        return json({ success: true, drafts, storageWarning: store.storageWarning(), sourceId: current.sourceId || UNVERIFIED_ITEM_SOURCE, sourceComplete: current.complete,
          muhasibWritesEnabled: MUHASIB_ITEM_WRITES_ENABLED, sourceMessage: current.complete ? null : "Unable to determine duplicate status." });
      }
      if (request.method !== "POST") return json({ success: false, code: "METHOD_NOT_ALLOWED" }, 405);
      if (action !== "save" && action !== "check") throw draftError("ACTION", "عملية غير معروفة");
      const input = draftInputSchema.parse(await readBody(request));
      if (action === "save" && !input.packagingRows.some(row => row.barcode.trim()))
        throw draftError("BARCODE_REQUIRED", "الباركود (كود الصنف) مطلوب لحفظ المسودة", 400);
      if(!input.sourceItemId && input.sourceTradeIds?.length) throw draftError('ITEM_CODE_RESERVED', 'لا يمكن تخصيص رقم تجاري موجود لصنف جديد', 409);
      // Original identifiers are references only: Flow never allocates an item/trade code.
      if (input.sourceItemId || input.itemCode) {
        try {
          const catalog = await readItemCardCatalog();
          if (catalog.sourceId !== input.sourceId) throw draftError('SOURCE_CHANGED', 'تغير مصدر الصنف؛ أعد تحميله', 409);
          if(input.sourceItemId) itemCardDetails(catalog, String(input.sourceItemId));
          else if(catalog.tables.barcodes.some(row => row['barcode'] === input.itemCode)) throw draftError('ITEM_CODE_RESERVED', 'الرقم التجاري/الباركود موجود؛ افتح بطاقة الصنف بدل إنشاء صنف جديد', 409);
        } catch (error) {
          if ((error as {status?: number}).status === 404 || (error as {status?: number}).status === 409) throw error;
          // Offline draft editing remains allowed, but duplicate evidence stays incomplete.
        }
      }
      const current = await source();
      if (action === "check") return json({ success: true, duplicateCheck: await store.check(input, current), storageWarning: store.storageWarning() });
      const existingDrafts = await store.list(current);
      if (!input.sourceItemId) {
        const sameName = existingDrafts.find(row => row.id !== input.id && normalizeItemName(row.tradeName) === normalizeItemName(input.tradeName));
        if (sameName) throw draftError("EXACT_NAME_EXISTS", `يوجد اسم مطابق في مسودة Flow: ${sameName.tradeName}`, 409);
      }
      for (const row of input.packagingRows) {
        if (!row.barcode) continue;
        const draftMatch = existingDrafts.find(draft => draft.id !== input.id && draft.packagingRows.some(pack => pack.barcode === row.barcode));
        if (draftMatch) throw draftError("BARCODE_DUPLICATE", `الباركود ${row.barcode} مستخدم في مسودة Flow: ${draftMatch.tradeName}`, 409);
        if (input.packagingRows.some(other => other.id !== row.id && other.barcode === row.barcode))
          throw draftError("BARCODE_DUPLICATE", `الباركود ${row.barcode} مكرر داخل البطاقة`, 409);
      }
      try {
        const catalog = await readItemCardCatalog();
        if (input.sourceItemId && catalog.sourceId !== input.sourceId)
          throw draftError("SOURCE_CHANGED", "تغير مصدر قاعدة البيانات؛ أعد تحميل بطاقة الصنف قبل الحفظ", 409);
        if (input.sourceItemId) itemCardDetails(catalog, String(input.sourceItemId));
        if (!input.sourceItemId) {
          const exactName = searchItemCards(catalog, input.tradeName, 1, false).rows.find(row => row.nameExact);
          if (exactName) throw draftError("EXACT_NAME_EXISTS", `يوجد صنف بالاسم نفسه: ${exactName.tradeName} · الكود ${exactName.tradeCodes.join("، ") || "غير مسجل"}`, 409);
        }
        for (const row of input.packagingRows) {
          if (!row.barcode) continue;
          const sourceMatch = catalog.tables.barcodes.find(barcode => String(barcode["barcode"] ?? "") === row.barcode && String(barcode["itemId"] ?? "") !== input.sourceItemId);
          if (sourceMatch) throw draftError("BARCODE_DUPLICATE", `الباركود ${row.barcode} مستخدم في المحاسب للصنف ${sourceMatch["itemId"]}`, 409);
        }
      } catch (error) {
        if ((error as { status?: number }).status) throw error;
        // Offline draft saves remain possible; the stored check stays incomplete.
      }
      return json({ success: true, ...(await store.save(input, current)), storageWarning: store.storageWarning() });
    } catch (e) {
      if (e instanceof ZodError) return json({ success: false, code: "VALIDATION", message: e.issues.map(issue => issue.message).join("؛ ") }, 400);
      const error = e as Error & { status?: number; code?: string };
      return json({ success: false, code: error.status ? error.code : "STORE_UNAVAILABLE", message: error.status ? error.message : "تعذر إتمام العملية؛ لم يتم تأكيد الحفظ" }, error.status || 503);
    }
  };
}
export const handleItemDraftRequest = createItemDraftHandler();
