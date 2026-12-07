import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import type { DraftInput, ItemDraft } from "@/lib/itemDrafts";

type Raw = Record<string, string | number | boolean | null>;
export type CardOptions = { groups: Raw[]; units: string[] };
export type CardHit = { itemId: number; tradeName: string | null; scientificName: string | null; tradeCodes: string[]; barcodes: string[]; exact: boolean; nameExact: boolean; flowDraft?: never };

export async function readCard(action: string, query: Record<string, string> = {}, signal?: AbortSignal) {
  const response = await fetch(`/_flow/item-drafts?${new URLSearchParams({ action, ...query })}`, { cache: "no-store", signal: signal || AbortSignal.timeout(65000) });
  const data = await response.json();
  if (!response.ok || !data.success) throw new Error(data.message || "تعذر الاتصال بالمحاسب");
  return data;
}

const value = (entry: unknown) => entry == null ? null : String(entry);
export function originalToDraft(data: { sourceId: string; item: Raw; trades: Raw[]; units: Raw[]; barcodes: Raw[] }): DraftInput {
  const units = [...data.units].sort((a, b) => Number(b["isDefault"] === true) - Number(a["isDefault"] === true));
  const rows: DraftInput["packagingRows"] = units.flatMap(unit => {
    const bars = data.barcodes.filter(barcode => String(barcode["unitId"]) === String(unit["unitId"]));
    return (bars.length ? bars : [null]).map((barcode, index) => ({
      id: crypto.randomUUID(), level: String(unit["unitName"] ?? ""), unitName: String(unit["unitName"] ?? ""),
      count: value(unit["factor"]), barcode: String(barcode?.["barcode"] ?? ""), isDefault: unit["isDefault"] === true && index === 0,
      sourceUnitId: value(unit["unitId"]), sourceBarcodeId: value(barcode?.["barcodeId"]),
      quantityRaw: value(unit["quantity"]), invertedRaw: value(unit["inverted"]),
    }));
  });
  for (const barcode of data.barcodes.filter(row => !data.units.some(unit => String(unit["unitId"]) === String(row["unitId"]))))
    rows.push({ id: crypto.randomUUID(), level: "", unitName: "", count: null, barcode: String(barcode["barcode"] ?? ""), isDefault: false,
      sourceUnitId: value(barcode["unitId"]), sourceBarcodeId: value(barcode["barcodeId"]) });
  const primaryTrade = data.trades[0];
  return {
    id: null, requestId: crypto.randomUUID(), version: 0, sourceId: data.sourceId, sourceItemId: String(data.item["itemId"]),
    sourceTradeIds: data.trades.map(trade => String(trade["tradeId"])), tradeName: String(primaryTrade?.["tradeName"] ?? ""),
    scientificName: String(data.item["scientificName"] ?? ""), groupId: value(data.item["groupId"]), formPackagingId: value(data.item["formPackagingId"]),
    quantityRounded: data.item["quantityRounded"] == null ? null : data.item["quantityRounded"] === true,
    originalImagePath: value(data.item["imagePath"]), imageDataUrl: null, packagingRows: rows, salePrices: [], originalPrices: [],
    expiryType: data.item["expiryTracked"] == null ? null : data.item["expiryTracked"] ? "with-expiry" : "without-expiry",
    reorderPoint: value(data.item["reorderPoint"]), hideFromLists: data.item["hideFromLists"] == null ? null : data.item["hideFromLists"] === true,
  };
}

export function ItemCardLookup({ value, drafts, onChange, onSelect, onDraftMatch, onBarcodeMatch, onNew, disabled }: {
  value: string; drafts: ItemDraft[]; onChange: (barcode: string) => void;
  onSelect: (draft: DraftInput, matchedBarcode: string) => void;
  onDraftMatch: (draft: ItemDraft, matchedBarcode: string) => void;
  onBarcodeMatch: (match: { source: "Almohaseb"; barcode: string; name: string } | null) => void;
  onNew: (sourceId?: string, barcode?: string) => void; disabled: boolean;
}) {
  const [hits, setHits] = useState<CardHit[]>([]);
  const [sourceId, setSourceId] = useState("");
  const [connected, setConnected] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState("");
  const selectRef = useRef(onSelect); selectRef.current = onSelect;
  const draftMatchRef = useRef(onDraftMatch); draftMatchRef.current = onDraftMatch;
  const barcodeMatchRef = useRef(onBarcodeMatch); barcodeMatchRef.current = onBarcodeMatch;

  useEffect(() => {
    const query = value.trim();
    setHits([]); setSearched(false); setError("");
    if (!query) { setBusy(false); return; }
    const flowMatch = drafts.find(draft => draft.packagingRows.some(row => row.barcode === query));
    if (flowMatch) {
      setBusy(false); setConnected(true); setSearched(true); setSourceId(flowMatch.sourceId);
      draftMatchRef.current(flowMatch, query);
      return;
    }
    const controller = new AbortController();
    setBusy(true);
    const timer = window.setTimeout(() => {
      void readCard("search", { q: query, mode: "barcode", page: "1", refresh: "1" }, controller.signal)
        .then(async data => {
          if (controller.signal.aborted) return;
          setHits(data.rows || []); setSourceId(data.sourceId); setConnected(true); setSearched(true);
          const exact = (data.rows || []).filter((row: CardHit) => row.exact);
          if (exact.length) {
            barcodeMatchRef.current({ source: "Almohaseb", barcode: query, name: exact[0]!.tradeName || "صنف موجود" });
          } else {
            barcodeMatchRef.current(null);
          }
          if (exact.length === 1) {
            const card = await readCard("card", { id: String(exact[0]!.itemId), refresh: "1" }, controller.signal);
            if (!controller.signal.aborted) selectRef.current(originalToDraft(card), query);
          }
        })
        .catch(error => { if (!controller.signal.aborted) { setError((error as Error).message); setConnected(false); setSearched(false); } })
        .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    }, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [value, drafts]);

  return <section className="space-y-2" aria-label="البحث بالباركود">
    <div className="flex items-center justify-between gap-2">
      <label className="flex-1 text-sm font-semibold">الباركود (كود الصنف)
        <span className="relative mt-1 block"><Search aria-hidden="true" className="absolute right-3 top-3.5 text-muted-foreground" size={18} />
          <Input aria-label="الباركود (كود الصنف)" required autoComplete="off" dir="ltr" inputMode="text" className="min-h-14 pr-10 text-lg"
            value={value} disabled={disabled} onChange={event => onChange(event.target.value)} placeholder="أدخل أو امسح باركود الصنف" />
        </span>
      </label>
      <span className={`mt-5 shrink-0 text-xs ${connected ? "text-emerald-700" : "text-muted-foreground"}`} aria-live="polite">{connected === null ? "" : connected ? "متصل" : "غير متصل"}</span>
    </div>
    {busy && <p role="status" className="text-sm text-muted-foreground">جارٍ البحث…</p>}
    {error && <p role="alert" className="rounded-md bg-amber-50 p-2 text-sm text-amber-950">تعذر الاتصال بالمحاسب؛ لا يمكن اعتبار الصنف غير موجود. حفظ مسودة Flow غير متحقق يظل متاحًا.</p>}
    {searched && !busy && !error && hits.length === 0 && <div className="rounded-md border border-slate-200 p-3 text-sm">
      <p>الصنف غير موجود، هل تريد إضافة صنف جديد؟</p>
      <button type="button" className="mt-2 min-h-10 font-semibold text-primary underline" onClick={() => { onNew(sourceId, value.trim()); setHits([]); setSearched(false); }}>إنشاء مسودة جديدة بهذا الباركود</button>
    </div>}
    {hits.length > 0 && <div className="max-h-56 divide-y overflow-y-auto rounded-md border">
      {hits.map(hit => <button key={hit.itemId} type="button" className="block min-h-14 w-full px-3 py-2 text-right hover:bg-muted" onClick={() => void readCard("card", { id: String(hit.itemId), refresh: "1" }).then(data => onSelect(originalToDraft(data), value.trim())).catch(error => setError((error as Error).message))}>
        <span className="block font-semibold">{hit.tradeName || "اسم تجاري غير مسجل"}</span>
        <span className="block text-sm text-muted-foreground">{hit.scientificName || "اسم علمي غير مسجل"}</span>
        <span className="block text-xs">الباركود: {hit.barcodes.join("، ") || "—"}</span>
      </button>)}
    </div>}
  </section>;
}
