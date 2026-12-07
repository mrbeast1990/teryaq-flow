import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { FolderOpen, Plus, Save } from "lucide-react";
import { AppShell } from "@/components/teryaq/AppShell";
import { PageHeader } from "@/components/teryaq/PageHeader";
import { ItemCardLookup, originalToDraft, readCard, type CardHit, type CardOptions } from "@/components/teryaq/ItemCardLookup";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { draftInputSchema, normalizeItemName, UNVERIFIED_ITEM_SOURCE, type DraftInput, type ItemDraft, type DuplicateCheck } from "@/lib/itemDrafts";

export const Route = createFileRoute("/item-card")({ head: () => ({ meta: [{ title: "بطاقة الصنف - Teryaq" }] }), component: ItemCardPage });
const uid = () => crypto.randomUUID();
type BarcodeMatch = { source: "Almohaseb" | "Flow"; barcode: string; name: string };
type NameSuggestion = CardHit | { itemId: null; tradeName: string; scientificName: string; tradeCodes: string[]; barcodes: string[]; exact: false; nameExact: true; flowDraft: ItemDraft };
const blank = (sourceId: string, barcode = ""): DraftInput => {
  const rowId = uid();
  return { id: null, requestId: uid(), version: 0, sourceId, tradeName: "", scientificName: "", groupId: null,
    packagingRows: [{ id: rowId, level: "علبة", unitName: "علبة", count: null, barcode, isDefault: true }],
    salePrices: [], expiryType: null, reorderPoint: null, hideFromLists: null };
};
const inputOf = (draft: ItemDraft): DraftInput => ({
  id: draft.id, requestId: uid(), version: draft.version, sourceId: draft.sourceId, tradeName: draft.tradeName,
  scientificName: draft.scientificName, packagingRows: draft.packagingRows, salePrices: draft.salePrices,
  expiryType: draft.expiryType, reorderPoint: draft.reorderPoint, hideFromLists: draft.hideFromLists,
  ...(draft.sourceItemId !== undefined ? { sourceItemId: draft.sourceItemId } : {}),
  ...(draft.itemCode !== undefined ? { itemCode: draft.itemCode } : {}),
  ...(draft.sourceTradeIds ? { sourceTradeIds: draft.sourceTradeIds } : {}),
  ...(draft.groupId !== undefined ? { groupId: draft.groupId } : {}),
});
const selectClass = "min-h-12 w-full rounded-md border border-input bg-background px-3 text-base";
function Field({ title, children }: { title: string; children: ReactNode }) {
  return <label className="flex min-w-0 flex-col gap-1 text-sm font-semibold">{title}{children}</label>;
}
async function draftApi(action: string, input?: DraftInput) {
  const response = await fetch(`/_flow/item-drafts?action=${action}`, input ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), cache: "no-store", signal: AbortSignal.timeout(65000),
  } : { cache: "no-store", signal: AbortSignal.timeout(65000) });
  const data = await response.json();
  if (!response.ok || !data.success) throw Object.assign(new Error(data.message || "تعذر إتمام الطلب"), { code: data.code });
  return data;
}

function ItemCardPage() {
  const [form, setForm] = useState<DraftInput | null>(null);
  const [drafts, setDrafts] = useState<ItemDraft[]>([]);
  const [sourceId, setSourceId] = useState<string>(UNVERIFIED_ITEM_SOURCE);
  const [barcodeValue, setBarcodeValue] = useState("");
  const [barcodeMatch, setBarcodeMatch] = useState<BarcodeMatch | null>(null);
  const [options, setOptions] = useState<CardOptions>({ groups: [], units: ["علبة"] });
  const [sourceUnavailable, setSourceUnavailable] = useState(false);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [duplicateCheck, setDuplicateCheck] = useState<DuplicateCheck | null>(null);
  const [nameHits, setNameHits] = useState<CardHit[]>([]);
  const [nameSearchFailed, setNameSearchFailed] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [draftManager, setDraftManager] = useState(false);
  const [confirmEdit, setConfirmEdit] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    let active = true;
    void draftApi("list").then(data => {
      if (!active) return;
      setDrafts(data.drafts);
      const nextSource = data.sourceId || UNVERIFIED_ITEM_SOURCE;
      setSourceId(nextSource);
      setSourceUnavailable(!data.sourceComplete);
      setStorageWarning(data.storageWarning || null);
      setForm(current => current || blank(nextSource));
    }).catch(e => active && setError((e as Error).message)).finally(() => active && setLoading(false));
    void readCard("options").then(data => {
      if (!active) return;
      setOptions({ groups: data.groups || [], units: [...new Set(["علبة", ...(data.units || [])])] });
      setSourceUnavailable(false);
    }).catch(() => active && setSourceUnavailable(true));
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const query = form?.tradeName.trim() || "";
    setNameHits([]);
    setNameSearchFailed(false);
    if (query.length < 2) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void readCard("search", { q: query, mode: "text", page: "1" }).then(data => {
        if (active) { setNameHits(data.rows || []); setSourceUnavailable(false); }
      }).catch(() => { if (active) { setNameSearchFailed(true); setSourceUnavailable(true); } });
    }, 350);
    return () => { active = false; window.clearTimeout(timer); };
  }, [form?.tradeName]);

  function update(change: (current: DraftInput) => DraftInput) {
    setForm(current => current ? { ...change(current), requestId: uid() } : current);
    setDuplicateCheck(null); setError(""); setNotice("");
  }
  function changeBarcode(barcode: string) {
    setBarcodeValue(barcode);
    setBarcodeMatch(null);
    update(current => ({ ...current, packagingRows: current.packagingRows.map((row, index) =>
      (row.isDefault || (!current.packagingRows.some(item => item.isDefault) && index === 0)) ? { ...row, barcode } : row) }));
  }
  function createNew(nextSource = sourceId, barcode = "") {
    setForm(blank(nextSource, barcode)); setBarcodeValue(barcode); setBarcodeMatch(null);
    setDuplicateCheck(null); setError(""); setNotice("");
  }
  function selectCard(next: DraftInput, matchedBarcode?: string) {
    const defaultRow = next.packagingRows.find(row => row.isDefault) || next.packagingRows[0];
    setSourceId(next.sourceId); setSourceUnavailable(false); setForm(next);
    setBarcodeValue(matchedBarcode ?? defaultRow?.barcode ?? "");
    setBarcodeMatch(matchedBarcode ? { source: "Almohaseb", barcode: matchedBarcode, name: next.tradeName } : null);
    setDuplicateCheck(null); setError("");
    setNotice(matchedBarcode ? "الباركود موجود في المحاسب؛ عُرض الصنف ولن يمكن حفظ نسخة مكررة." : "تم تحميل بيانات الصنف كمسودة في Flow فقط؛ لم يتغير المحاسب.");
  }
  function openDraft(draft: ItemDraft, matchedBarcode?: string) {
    const next = inputOf(draft);
    const row = next.packagingRows.find(item => item.isDefault) || next.packagingRows[0];
    setSourceId(draft.sourceId); setForm(next); setBarcodeValue(matchedBarcode ?? row?.barcode ?? "");
    setBarcodeMatch(matchedBarcode ? { source: "Flow", barcode: matchedBarcode, name: draft.tradeName } : null);
    setDuplicateCheck(draft.duplicateCheck); setNotice("فُتحت المسودة المحفوظة في Flow."); setError(""); setDraftManager(false);
  }
  function matchFlowDraft(draft: ItemDraft, barcode: string) {
    openDraft(draft, barcode);
  }

  function exactMatches(name: string): NameSuggestion[] {
    const normalized = normalizeItemName(name);
    if (!normalized) return [];
    return [
      ...nameHits.filter(hit => hit.nameExact && normalizeItemName(hit.tradeName || "") === normalized),
      ...drafts.filter(draft => draft.id !== form?.id && normalizeItemName(draft.tradeName) === normalized)
        .map(draft => ({ itemId: null, tradeName: draft.tradeName, scientificName: draft.scientificName, tradeCodes: [], barcodes: [], exact: false as const, nameExact: true as const, flowDraft: draft })),
    ];
  }
  const exactNameHits = form ? exactMatches(form.tradeName) : [];
  const normalizedName = normalizeItemName(form?.tradeName || "");
  const localNameMatches = drafts.filter(draft => draft.id !== form?.id && normalizedName.length >= 2
    && normalizeItemName(draft.tradeName).includes(normalizedName) && normalizeItemName(draft.tradeName) !== normalizedName);
  const defaultRow = form?.packagingRows.find(row => row.isDefault) || form?.packagingRows[0];

  function advanceOnEnter(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Enter" || event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    if (target instanceof HTMLButtonElement || target instanceof HTMLSelectElement && target.getAttribute("role") === "combobox") return;
    event.preventDefault();
    const controls = [...(formRef.current?.querySelectorAll<HTMLElement>("input:not([type=hidden]),select,button[type=submit]") || [])]
      .filter(el => !el.hasAttribute("disabled") && el.getAttribute("type") !== "button" && el.offsetParent !== null);
    const index = controls.indexOf(target);
    if (index >= 0 && index + 1 < controls.length) controls[index + 1]?.focus();
    else formRef.current?.requestSubmit();
  }
  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (!form || busy) return;
    if (!barcodeValue.trim()) { setError("الباركود (كود الصنف) مطلوب."); return; }
    if (barcodeMatch) { setError(`الباركود ${barcodeMatch.barcode} مستخدم في ${barcodeMatch.source === "Flow" ? "مسودة Flow" : "المحاسب"} للصنف «${barcodeMatch.name}»؛ لا يمكن الحفظ.`); return; }
    if (exactNameHits.length && !form.sourceItemId) { setError("يوجد صنف بالاسم نفسه. افتح الصنف الموجود بدل حفظ صنف جديد."); return; }
    const parsed = draftInputSchema.safeParse(form);
    if (!parsed.success) { setError(parsed.error.issues.map(issue => issue.message).join("؛ ")); return; }
    if (form.id) { setConfirmEdit(true); return; }
    await persist(parsed.data);
  }
  async function persist(input: DraftInput) {
    setBusy(true); setError(""); setNotice("");
    try {
      const checked = await draftApi("check", input);
      setDuplicateCheck(checked.duplicateCheck);
      const duplicateBarcode = input.packagingRows.find(row => row.barcode && checked.duplicateCheck.candidates.some((candidate: DuplicateCheck["candidates"][number]) => candidate.barcode === row.barcode));
      if (duplicateBarcode) throw Object.assign(new Error(`الباركود ${duplicateBarcode.barcode} مستخدم بالفعل؛ لم تُحفظ المسودة.`), { code: "BARCODE_DUPLICATE" });
      const data = await draftApi("save", input);
      const saved = data.draft as ItemDraft;
      setForm(inputOf(saved)); setDrafts(current => [saved, ...current.filter(row => row.id !== saved.id)]);
      setDuplicateCheck(saved.duplicateCheck); setStorageWarning(data.storageWarning || null);
      setNotice("حُفظت المسودة داخل Flow فقط. لم تتم كتابة أي بيانات في المحاسب 3.");
    } catch (e) {
      const error = e as Error & { code?: string };
      setError(error.message);
      if (error.code === "EXACT_NAME_EXISTS") setNotice("يمكنك فتح الصنف المطابق من اقتراحات الاسم.");
    } finally { setBusy(false); }
  }

  return <AppShell>
    <PageHeader title="بطاقة الصنف" actions={<Button type="button" variant="outline" size="sm" onClick={() => setDraftManager(true)} aria-label="المسودات"><FolderOpen size={17} />المسودات</Button>} />
    <main dir="rtl" className="mx-auto min-w-0 max-w-xl pb-[calc(10rem+env(safe-area-inset-bottom))]" style={{ overflowWrap: "anywhere" }}>
      {storageWarning && <p role="alert" className="mb-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{storageWarning}</p>}
      {error && <p role="alert" className="mb-3 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900">{error}</p>}
      {notice && <p role="status" className="mb-3 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}
      {sourceUnavailable && <p role="status" className="mb-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">تعذر الاتصال بالمحاسب؛ لا يمكن تأكيد عدم وجود الصنف أو اكتمال فحص الباركود. يمكنك حفظ مسودة غير متحققة في Flow.</p>}
      {barcodeMatch && <p role="alert" className="mb-3 rounded-md border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-900">هذا الباركود مستخدم في {barcodeMatch.source === "Flow" ? "مسودة Flow" : "المحاسب 3"}: {barcodeMatch.name}. تم عرض البطاقة والحفظ ممنوع.</p>}
      {loading && <p role="status" className="py-2 text-sm text-muted-foreground">جارٍ تحميل المسودات…</p>}
      {form && <form ref={formRef} onSubmit={save} onKeyDown={advanceOnEnter} className="space-y-3">
        <ItemCardLookup value={barcodeValue} drafts={drafts} onChange={changeBarcode} onSelect={selectCard} onDraftMatch={matchFlowDraft}
          onBarcodeMatch={match => setBarcodeMatch(match)} onNew={createNew} disabled={busy || loading} />
        <Field title="الاسم التجاري · إلزامي">
          <Input autoComplete="off" aria-label="الاسم التجاري" required className="min-h-14 text-lg" value={form.tradeName}
            onChange={event => update(current => ({ ...current, tradeName: event.target.value }))} placeholder="اكتب اسم الصنف" />
        </Field>
        {normalizedName.length >= 2 && <div className="-mt-1 space-y-2" aria-label="اقتراحات الاسم">
          {exactNameHits.map((hit, index) => <button key={`exact-${index}`} type="button" className="w-full rounded-md border border-red-200 bg-red-50 p-3 text-right text-sm"
            onClick={() => "flowDraft" in hit && hit.flowDraft ? openDraft(hit.flowDraft) : hit.itemId != null && void readCard("card", { id: String(hit.itemId), refresh: "1" }).then(data => selectCard(originalToDraft(data))).catch(() => setError("تعذر فتح بطاقة الصنف؛ تحقق من اتصال المحاسب."))}>
            <strong className="block text-red-900">اسم مطابق: افتح الصنف الموجود</strong>
            <span>{hit.tradeName} · {"flowDraft" in hit && hit.flowDraft ? "مسودة Flow" : `الباركود ${hit.barcodes.join("، ") || "غير مسجل"}`}</span>
          </button>)}
          {exactNameHits.length > 0 && <p className="text-sm font-semibold text-red-800">لا يمكن حفظ صنف جديد بهذا الاسم المطابق.</p>}
          {nameSearchFailed && <p role="status" className="text-sm text-amber-900">تعذر الاتصال بالمحاسب؛ نتائج الأصناف المحاسبية غير مكتملة.</p>}
          {!nameSearchFailed && !nameHits.some(hit => hit.nameExact) && <div className="space-y-1">
            {nameHits.filter(hit => !hit.nameExact).slice(0, 5).map(hit => <button key={`hit-${hit.itemId}`} type="button" className="w-full rounded-md border p-3 text-right text-sm hover:bg-muted"
              onClick={() => void readCard("card", { id: String(hit.itemId), refresh: "1" }).then(data => selectCard(originalToDraft(data))).catch(() => setError("تعذر فتح بطاقة الصنف؛ تحقق من اتصال المحاسب."))}>
              <span className="block font-semibold">{hit.tradeName || "اسم تجاري غير مسجل"}</span>
              <span className="block text-muted-foreground">{hit.scientificName || "—"}</span>
              <span className="block text-xs">الباركود: {hit.barcodes.join("، ") || "—"}</span>
              <span className="mt-1 block text-xs font-semibold text-amber-800">اسم مشابه؛ لا يمنع الحفظ</span>
            </button>)}
          </div>}
        </div>}
        {normalizedName.length >= 2 && drafts.filter(draft => draft.id !== form.id && normalizeItemName(draft.tradeName).includes(normalizedName)
          && normalizeItemName(draft.tradeName) !== normalizedName).map(draft => <button key={`draft-${draft.id}`} type="button" className="w-full rounded-md border p-3 text-right text-sm" onClick={() => openDraft(draft)}>
          <span className="block font-semibold">{draft.tradeName}</span><span className="text-xs text-amber-800">مسودة مشابهة في Flow؛ لا تمنع الحفظ</span>
        </button>)}
        <Field title="الاسم العلمي · اختياري">
          <Input aria-label="الاسم العلمي" className="min-h-12 text-base" value={form.scientificName} onChange={event => update(current => ({ ...current, scientificName: event.target.value }))} />
        </Field>
        <Field title="المجموعة · اختياري">
          <select aria-label="المجموعة" className={selectClass} value={form.groupId ?? ""} onChange={event => update(current => ({ ...current, groupId: event.target.value || null }))}>
            <option value="">بدون مجموعة</option>
            {form.groupId && !options.groups.some(row => String(row["id"]) === form.groupId) && <option value={form.groupId}>{form.groupId}</option>}
            {options.groups.map(row => <option key={String(row["id"])} value={String(row["id"])}>{String(row["name"] ?? "")}</option>)}
          </select>
        </Field>
        <Field title="نوع الوحدة">
          <select aria-label="نوع الوحدة" className={selectClass} value={defaultRow?.unitName || "علبة"} onChange={event => update(current => ({ ...current,
            packagingRows: current.packagingRows.map(row => row.id === defaultRow?.id ? { ...row, unitName: event.target.value, level: event.target.value } : row) }))}>
            {[...new Set(["علبة", ...options.units, ...(defaultRow?.unitName ? [defaultRow.unitName] : [])])].map(unit => <option key={unit} value={unit}>{unit}</option>)}
          </select>
        </Field>
        <Field title="عدد الأشرطة في العلبة">
          <Input aria-label="عدد الأشرطة في العلبة" inputMode="numeric" className="min-h-12 text-base" value={defaultRow?.count ?? ""} placeholder="يُترك فارغًا إن لم ينطبق"
            onChange={event => update(current => ({ ...current, packagingRows: current.packagingRows.map(row => row.id === defaultRow?.id ? { ...row, count: event.target.value || null } : row) }))} />
        </Field>
        <Field title="نوع الصلاحية">
          <select aria-label="نوع الصلاحية" className={selectClass} value={form.expiryType ?? ""} onChange={event => update(current => ({ ...current, expiryType: (event.target.value || null) as DraftInput["expiryType"] }))}>
            <option value="">اختر نوع الصلاحية</option><option value="with-expiry">يتبع الصلاحية</option><option value="without-expiry">لا يتبع الصلاحية</option>
          </select>
        </Field>
        <p className="text-xs text-muted-foreground">المسودة تعريفية فقط. كمية البداية صفر، ولا تنشأ حركة مخزون أو كتابة في المحاسب.</p>
      </form>}
    </main>

    <div className="fixed inset-x-0 z-20 border-t bg-card/95 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur" style={{ bottom: "calc(4.25rem + env(safe-area-inset-bottom))" }}>
      <div className="mx-auto flex max-w-xl gap-2">
        <Button type="button" variant="outline" className="min-h-12" onClick={() => createNew()} aria-label="مسودة جديدة"><Plus size={18} /></Button>
        <Button type="button" className="min-h-12 flex-1 text-base" disabled={!form || busy || loading || !barcodeValue.trim() || Boolean(barcodeMatch) || !form.tradeName.trim() || Boolean(exactNameHits.length && !form.sourceItemId)} onClick={() => formRef.current?.requestSubmit()}>
          {busy ? "جارٍ حفظ المسودة…" : <><Save size={18} /> حفظ المسودة</>}
        </Button>
      </div>
    </div>

    <AlertDialog open={draftManager} onOpenChange={setDraftManager}><AlertDialogContent dir="rtl"><AlertDialogHeader><AlertDialogTitle>مسودات بطاقة الصنف</AlertDialogTitle></AlertDialogHeader>
      <div className="max-h-[55dvh] space-y-2 overflow-y-auto">{drafts.length === 0 && <p className="text-sm text-muted-foreground">لا توجد مسودات محفوظة.</p>}
        {drafts.map(draft => <Button key={draft.id} type="button" variant="outline" className="w-full justify-start" onClick={() => openDraft(draft)}>{draft.tradeName || "مسودة بلا اسم"} · {draft.version}</Button>)}
      </div><AlertDialogFooter><AlertDialogCancel>إغلاق</AlertDialogCancel></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
    <AlertDialog open={confirmEdit} onOpenChange={setConfirmEdit}><AlertDialogContent dir="rtl"><AlertDialogHeader><AlertDialogTitle>سيتم تعديل المسودة الحالية داخل Flow</AlertDialogTitle></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>إلغاء</AlertDialogCancel><AlertDialogAction onClick={() => { setConfirmEdit(false); if (form) void persist(draftInputSchema.parse(form)); }}>تأكيد الحفظ</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
  </AppShell>;
}
