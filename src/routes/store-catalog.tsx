import { createFileRoute } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { Plus, Pencil, Eye, EyeOff, LogOut, X } from "lucide-react";
import { PageHeader } from "@/components/teryaq/PageHeader";
import type { CatalogItem } from "@/lib/storeCatalog.server";

export const Route = createFileRoute("/store-catalog")({
  component: Catalog,
  head: () => ({ meta: [{ title: "كتالوج المتجر | Teryaq" }] }),
});
const labels = { draft: "مسودة", published: "منشور", hidden: "مخفي", coming_soon: "قريباً" };
const primary =
  "flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50";
const secondary =
  "flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-bold disabled:opacity-50";
const input =
  "mt-1 block min-h-11 w-full rounded-lg border border-border bg-background px-3 text-base";

function Catalog() {
  const [token, setToken] = useState("");
  const [rows, setRows] = useState<CatalogItem[]>([]);
  const [filter, setFilter] = useState("");
  const [edit, setEdit] = useState<CatalogItem | null | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const shown = rows.filter((r) => !filter || r.publish_status === filter);
  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذر الاتصال");
    } finally {
      setBusy(false);
    }
  }
  async function request(
    key: string,
    suffix = "",
    method = "GET",
    body?: unknown,
    row?: CatalogItem,
  ) {
    const response = await fetch("/api/store/catalog" + suffix, {
      method,
      cache: "no-store",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
        ...(row ? { "If-Match": row.updated_at } : {}),
      },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "تعذر تنفيذ الطلب");
    return result;
  }
  function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const key = String(new FormData(e.currentTarget).get("key")).trim();
    void run(async () => {
      const data = await request(key);
      setRows(data.rows);
      setToken(key);
    });
  }
  function update(row: CatalogItem) {
    setRows((old) =>
      [row, ...old.filter((r) => r.id !== row.id)].sort(
        (a, b) => a.display_order - b.display_order,
      ),
    );
    setFilter("");
    setEdit(undefined);
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const field = (key: string) => String(data.get(key) ?? "").trim();
    const amount = (key: string) => (field(key) === "" ? null : Number(field(key)));
    const values = {
      store_name: field("store_name"),
      store_description: field("store_description"),
      category_id: field("category_id") || null,
      image_url: field("image_url") || null,
      approved_store_price: amount("approved_store_price"),
      price_unit_label: field("price_unit_label") || null,
      display_order: amount("display_order"),
      featured: data.has("featured"),
    };
    void run(async () =>
      update(
        edit
          ? await request(
              token,
              "/" + edit.id,
              "PATCH",
              { ...values, publish_status: field("status") },
              edit,
            )
          : await request(token, "", "POST", {
              ...values,
              item_no: amount("item_no"),
              internal_item_name: field("internal_item_name"),
            }),
      ),
    );
  }
  const alert = error && (
    <p role="alert" className="py-2 text-sm text-destructive">
      {error}
    </p>
  );
  return (
    <main dir="rtl" className="mx-auto max-w-4xl space-y-4 p-4">
      <PageHeader
        title="كتالوج المتجر"
        showBack
        actions={
          token ? (
            <button
              disabled={busy}
              title="خروج"
              aria-label="خروج"
              onClick={() => {
                setToken("");
                setRows([]);
                setEdit(undefined);
                setError("");
              }}
            >
              <LogOut size={20} />
            </button>
          ) : undefined
        }
      />
      {!token ? (
        <form onSubmit={login} className="mx-auto max-w-sm space-y-4 pt-10">
          <label className="block">
            رمز مسؤول الكتالوج
            <input
              name="key"
              required
              type="password"
              autoComplete="off"
              dir="ltr"
              className={input}
            />
          </label>
          {alert}
          <button className={primary + " w-full"} disabled={busy}>
            دخول
          </button>
        </form>
      ) : edit !== undefined ? (
        <form onSubmit={save} className="space-y-4 text-sm">
          <div className="flex items-center justify-between">
            <h2 className="font-bold">{edit ? "تحرير المنتج" : "مسودة جديدة"}</h2>
            <button
              type="button"
              disabled={busy}
              aria-label="إغلاق"
              onClick={() => {
                setEdit(undefined);
                setError("");
              }}
            >
              <X />
            </button>
          </div>
          <fieldset disabled={busy} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label>
              رقم الصنف في المحاسب
              <input
                name="item_no"
                type="number"
                required
                readOnly={!!edit}
                min="1"
                defaultValue={edit?.item_no}
                className={input}
              />
            </label>
            <label>
              الاسم الداخلي
              <input
                name="internal_item_name"
                required
                readOnly={!!edit}
                defaultValue={edit?.internal_item_name}
                className={input}
              />
            </label>
            <p className="text-muted-foreground sm:col-span-2">
              مرجع يدوي غير متحقق منه · السعر المرجعي للمراجعة فقط:{" "}
              {edit?.reference_price ?? "غير متاح"}
            </p>
            <label>
              اسم المتجر للمنتج
              <input name="store_name" required defaultValue={edit?.store_name} className={input} />
            </label>
            <label>
              مرجع الفئة
              <input name="category_id" defaultValue={edit?.category_id ?? ""} className={input} />
            </label>
            <label className="sm:col-span-2">
              الوصف
              <textarea
                name="store_description"
                rows={3}
                defaultValue={edit?.store_description}
                className={input}
              />
            </label>
            <label className="sm:col-span-2">
              رابط الصورة (HTTPS)
              <input
                type="url"
                dir="ltr"
                name="image_url"
                defaultValue={edit?.image_url ?? ""}
                className={input}
              />
            </label>
            <label>
              سعر المتجر المعتمد (د.ل)
              <input
                type="number"
                min="0"
                step="any"
                name="approved_store_price"
                defaultValue={edit?.approved_store_price ?? ""}
                className={input}
              />
            </label>
            <label>
              وحدة السعر
              <input
                name="price_unit_label"
                defaultValue={edit?.price_unit_label ?? ""}
                className={input}
              />
            </label>
            <label>
              ترتيب العرض
              <input
                type="number"
                name="display_order"
                required
                min="0"
                defaultValue={edit?.display_order ?? 0}
                className={input}
              />
            </label>
            {edit && (
              <label>
                الحالة بعد الحفظ
                <select
                  className={input}
                  name="status"
                  defaultValue={edit.publish_status === "coming_soon" ? "coming_soon" : "draft"}
                >
                  <option value="draft">مسودة</option>
                  <option value="coming_soon">قريباً</option>
                </select>
              </label>
            )}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="size-5"
                name="featured"
                defaultChecked={edit?.featured}
              />
              منتج مميز
            </label>
          </fieldset>
          {edit?.is_active && <p>سيعود المنتج إلى مسودة غير منشورة عند التعديل.</p>}
          {alert}
          <button className={primary + " w-full"} disabled={busy}>
            حفظ المسودة
          </button>
        </form>
      ) : (
        <>
          <div className="flex justify-between gap-2">
            <select
              aria-label="حالة النشر"
              className={secondary}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">كل الحالات</option>
              {Object.entries(labels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
            <button
              className={primary}
              disabled={busy}
              onClick={() => {
                setError("");
                setEdit(null);
              }}
            >
              <Plus size={18} />
              إضافة منتج
            </button>
          </div>
          {alert}
          {!shown.length && (
            <p className="py-12 text-center text-muted-foreground">لا توجد منتجات مطابقة</p>
          )}
          {shown.map((row) => (
            <article key={row.id} className="card-surface space-y-2 break-words p-3 text-sm">
              <div className="flex justify-between gap-2">
                <strong>{row.store_name}</strong>
                <span className="shrink-0 text-primary">{labels[row.publish_status]}</span>
              </div>
              <p className="text-muted-foreground">
                #{row.item_no} · {row.internal_item_name}
              </p>
              <p>
                السعر المعتمد: {row.approved_store_price ?? "غير محدد"} {row.price_unit_label} ·
                المرجعي: {row.reference_price ?? "غير متاح"}
              </p>
              <div className="flex gap-2">
                <button
                  className={secondary}
                  disabled={busy}
                  onClick={() => {
                    setEdit(row);
                    setError("");
                  }}
                >
                  <Pencil size={15} />
                  تحرير
                </button>
                {(["publish", "hide"] as const).map((action) =>
                  (action === "publish" && row.is_active) ||
                  (action === "hide" && row.publish_status === "hidden") ? null : (
                    <button
                      key={action}
                      className={secondary}
                      disabled={busy}
                      onClick={() =>
                        void run(async () =>
                          update(
                            await request(
                              token,
                              "/" + row.id + "/" + action,
                              "POST",
                              undefined,
                              row,
                            ),
                          ),
                        )
                      }
                    >
                      {action === "publish" ? (
                        <>
                          <Eye size={16} />
                          نشر
                        </>
                      ) : (
                        <>
                          <EyeOff size={16} />
                          إخفاء
                        </>
                      )}
                    </button>
                  ),
                )}
              </div>
            </article>
          ))}
        </>
      )}
    </main>
  );
}
