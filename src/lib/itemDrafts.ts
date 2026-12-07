export const MUHASIB_ITEM_WRITES_ENABLED = false as const;
export const UNVERIFIED_ITEM_SOURCE = "unverified" as const;

export function normalizeItemName(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

import { z } from "zod";

const text = z.string().max(500);
const decimal = z.string().max(60).regex(/^\d+(?:\.\d+)?$/, "قيمة عشرية غير سالبة مطلوبة");
const optionalDecimal = decimal.nullable();
export const draftImageSchema = z.string().max(280000).regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/, 'صورة PNG أو JPEG أو WebP مطلوبة').refine(v => {
  const payload = v.split(',')[1] || '';
  if (v.startsWith('data:image/png;')) return payload.startsWith('iVBORw0KGgo');
  if (v.startsWith('data:image/jpeg;')) return payload.startsWith('/9j/');
  return payload.startsWith('UklGR');
}, 'محتوى الصورة لا يطابق نوعها');
export const packagingSchema = z.object({
  id: z.string().uuid(), level: text, unitName: text,
  count: optionalDecimal.refine(v => v === null || /[1-9]/.test(v), "العدد يجب أن يكون أكبر من صفر"),
  barcode: z.string().max(500), isDefault: z.boolean(),
  sourceUnitId: z.string().nullable().optional(), sourceBarcodeId: z.string().nullable().optional(),
  quantityRaw: z.string().nullable().optional(), invertedRaw: z.string().nullable().optional(),
}).strict();
export const draftInputSchema = z.object({
  id: z.string().uuid().nullable(), requestId: z.string().uuid(),
  version: z.number().int().nonnegative(), sourceId: z.union([z.literal(UNVERIFIED_ITEM_SOURCE), z.string().regex(/^[a-f0-9]{64}$/)]),
  tradeName: text.refine(v => v.trim().length > 0, "الاسم التجاري مطلوب لمسودة Flow"),
  scientificName: text, packagingRows: z.array(packagingSchema).max(100),
  sourceItemId: z.string().regex(/^\d+$/).nullable().optional(),
  itemCode: z.string().max(30, 'الرقم التجاري بحد أقصى 30 حرفًا').nullable().optional(),
  quantityRounded: z.boolean().nullable().optional(),
  imageDataUrl: draftImageSchema.nullable().optional(),
  originalImagePath: z.string().max(2000).nullable().optional(),
  sourceTradeIds: z.array(z.string().regex(/^\d+$/)).max(100).optional(),
  groupId: z.string().nullable().optional(), formPackagingId: z.string().nullable().optional(),
  originalPrices: z.array(z.object({ chargeId: z.string(), stockId: z.string(), value: z.string().nullable(), value2: z.string().nullable(), rate: z.string().nullable(), isDefault: z.boolean().nullable() }).strict()).max(1000).optional(),
  salePrices: z.array(z.object({ packagingRowId: z.string().uuid(), price: optionalDecimal,
    kind: z.enum(['wholesale','retail','rate']).optional(), isDefault: z.boolean().optional() }).strict()).max(3),
  expiryType: z.enum(["with-expiry", "without-expiry"]).nullable(),
  reorderPoint: optionalDecimal, hideFromLists: z.boolean().nullable(),
}).strict().superRefine((value, ctx) => {
  const ids = value.packagingRows.map(row => row.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "معرّفات العبوات مكررة" });
  if (value.packagingRows.filter(row => row.isDefault).length > 1)
    ctx.addIssue({ code: "custom", message: "يمكن اختيار عبوة افتراضية واحدة فقط" });
  if (value.salePrices.some(row => !ids.includes(row.packagingRowId)))
    ctx.addIssue({ code: "custom", message: "اختر عبوة موجودة لكل سعر" });
  if (value.salePrices.filter(row => row.isDefault).length > 1) ctx.addIssue({ code: 'custom', message: 'اختر سعرًا افتراضيًا واحدًا' });
  if ((value.id === null && value.version !== 0) || (value.id !== null && value.version < 1))
    ctx.addIssue({ code: "custom", message: "إصدار المسودة غير صحيح" });
});
export type DraftInput = z.infer<typeof draftInputSchema>;
export type PackagingRow = z.infer<typeof packagingSchema>;
export type BarcodeEvidence = { barcode: string; itemId: string; itemName: string; packagingLevel: string; source: "Almohaseb" };
export type BarcodeSource = { sourceId: string | null; complete: boolean; reasons: string[]; rows: BarcodeEvidence[] };
export type DuplicateCandidate = { barcode: string; packagingRowId: string; packagingLevel: string; existingId: string; existingName: string; existingPackaging: string; source: "same-draft" | "Flow-draft" | "Almohaseb" };
export type DuplicateCheck = { status: "incomplete" | "candidates" | "clear"; requiresReview: boolean; candidates: DuplicateCandidate[]; reasons: string[]; checkedAt: string; muhasibBehavior: "UNKNOWN" };
export type ItemDraft = Omit<DraftInput, "id"> & { id: string; status: "draft"; createdAt: string; updatedAt: string; duplicateCheck: DuplicateCheck; incompleteReasons: string[] };

export function incompleteReasons(input: DraftInput) {
  const reasons: string[] = [];
  if (!input.packagingRows.some(row => row.isDefault)) reasons.push("لم تُحدد العبوة الافتراضية");
  if (input.packagingRows.some(row => !row.level.trim() || !row.unitName.trim() || row.count === null)) reasons.push("بيانات العبوات غير مكتملة");
  if (input.expiryType === null) reasons.push("لم يُحدد نوع الصلاحية");
  return reasons;
}

export function checkDuplicates(input: DraftInput, drafts: ItemDraft[], source: BarcodeSource, now: string): DuplicateCheck {
  const candidates: DuplicateCandidate[] = [];
  const nameMatches = new Set<string>();
  for (const other of source.rows) {
    if (source.sourceId !== input.sourceId && input.sourceId !== UNVERIFIED_ITEM_SOURCE) continue;
    if (other.itemId !== input.sourceItemId && normalizeItemName(other.itemName) === normalizeItemName(input.tradeName) && !nameMatches.has(other.itemId)) {
      nameMatches.add(other.itemId);
      candidates.push({ barcode: 'تطابق الاسم التجاري', packagingRowId: '', packagingLevel: '', existingId: other.itemId,
        existingName: other.itemName, existingPackaging: '', source: 'Almohaseb' });
    }
  }
  for (const other of drafts) if (other.id !== input.id && normalizeItemName(other.tradeName) === normalizeItemName(input.tradeName) && (other.sourceId === input.sourceId || other.sourceId === UNVERIFIED_ITEM_SOURCE || input.sourceId === UNVERIFIED_ITEM_SOURCE))
    candidates.push({ barcode: 'تطابق الاسم التجاري', packagingRowId: '', packagingLevel: '', existingId: other.id, existingName: other.tradeName, existingPackaging: '', source: 'Flow-draft' });
  for (const row of input.packagingRows) {
    if (!row.barcode) continue;
    const add = (source: DuplicateCandidate["source"], existingId: string, existingName: string, existingPackaging: string) =>
      candidates.push({ barcode: row.barcode, packagingRowId: row.id, packagingLevel: row.level, existingId, existingName, existingPackaging, source });
    for (const other of input.packagingRows)
      if (other.id !== row.id && other.barcode === row.barcode) add("same-draft", other.id, input.tradeName, other.level);
    for (const draft of drafts)
      if (draft.id !== input.id && (draft.sourceId === input.sourceId || draft.sourceId === UNVERIFIED_ITEM_SOURCE || input.sourceId === UNVERIFIED_ITEM_SOURCE))
        for (const other of draft.packagingRows)
          if (other.barcode === row.barcode) add("Flow-draft", draft.id, draft.tradeName, other.level);
    if (source.sourceId === input.sourceId || input.sourceId === UNVERIFIED_ITEM_SOURCE)
      for (const other of source.rows)
        if (other.barcode === row.barcode && other.itemId !== input.sourceItemId) add("Almohaseb", other.itemId, other.itemName, other.packagingLevel);
  }
  const reasons = [...source.reasons];
  if (input.sourceId === UNVERIFIED_ITEM_SOURCE) reasons.push("مصدر المسودة غير متحقق؛ التطابقات من المصدر المتاح تحتاج مراجعة ولا تعني ربط المسودة به");
  if (!source.complete || source.sourceId !== input.sourceId) reasons.push("Unable to determine duplicate status.");
  if (input.packagingRows.some(row => !row.barcode) || !input.packagingRows.length) reasons.push("باركودات المسودة غير مكتملة");
  // Keep prior positive evidence visible when the current source cannot fully verify it.
  if (reasons.length) {
    const previous = drafts.find(draft => draft.id === input.id)?.duplicateCheck;
    if (previous?.candidates.length) {
      for (const candidate of previous.candidates)
        if (!candidates.some(current => JSON.stringify(current) === JSON.stringify(candidate))) candidates.push(candidate);
      reasons.push("تتضمن النتائج تطابقات سابقة لم تُعد مراجعتها بالكامل؛ قد تخص بيانات قبل التعديل");
      reasons.push(...previous.reasons);
    }
  }
  return { status: reasons.length ? "incomplete" : candidates.length ? "candidates" : "clear", requiresReview: candidates.length > 0, candidates,
    reasons: [...new Set(reasons)], checkedAt: now, muhasibBehavior: "UNKNOWN" };
}
