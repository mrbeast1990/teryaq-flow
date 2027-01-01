import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, open, readFile, rename, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const name = z.string().trim().min(1).max(200);
const price = z.number().finite().nonnegative().nullable();
export const storeCategories = {
  cosmetics: "الكوزمتك",
  baby_supplies: "مستلزمات الأطفال",
  vitamins_supplements: "الفيتامينات والمكملات",
} as const;
const managedFields = {
  usage_instructions: z.string().trim().max(5000).optional(),
  image_refs: z
    .array(z.string().regex(/^products\/[a-f0-9]{32}\.(?:jpg|png|webp)$/))
    .max(8)
    .refine((refs) => new Set(refs).size === refs.length)
    .optional(),
};
const identity = z.object({
  item_no: z.number().int().positive().safe(),
  internal_item_name: name,
  reference_price: price.default(null),
});
const legacyFields = z.object({
  store_name: name,
  store_description: z.string().trim().max(5000).default(""),
  category_id: name.nullable().default(null),
  image_url: z
    .string()
    .max(2048)
    .url()
    .regex(/^https:\/\//i)
    .nullable()
    .default(null),
  approved_store_price: price.default(null),
  price_unit_label: name.nullable().default(null),
  display_order: z.number().int().nonnegative().safe().default(0),
  featured: z.boolean().default(false),
});
const fields = legacyFields.extend(managedFields);
const create = identity.merge(fields).strict();
const createDraft = create.extend({ publish_status: z.literal("draft").optional() });
const managedInput = fields
  .omit({ image_url: true })
  .extend({
    category_id: z
      .enum(["cosmetics", "baby_supplies", "vitamins_supplements"])
      .nullable()
      .default(null),
  })
  .strict();
const patch = fields
  .partial()
  .extend({
    publish_status: z.enum(["draft", "coming_soon"]).optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0);
const status = z.enum(["draft", "published", "hidden", "coming_soon"]);
const record = create
  .extend({
    id: z.string().uuid(),
    publish_status: status,
    is_active: z.boolean(),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
    last_reviewed_at: z.string().datetime().nullable(),
    created_by: name,
    updated_by: name,
  })
  .strict();
export type CatalogItem = z.infer<typeof record>;
export function customerVisible(item: Pick<CatalogItem, "publish_status" | "is_active">) {
  return item.publish_status === "published" && item.is_active === true;
}

function reply(status: number, data: unknown) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store", Vary: "Authorization" },
  });
}
function fail(status: number, message: string) {
  return reply(status, { message });
}

// Only a pre-provisioned administrator token is trusted, never identity headers.
export function catalogAdminIdentity(request: Request, config: string) {
  const token = /^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(request.headers.get("authorization") || "");
  if (!token) return null;
  const digest = createHash("sha256").update(token[1]!).digest();
  const admins = z.record(name, z.string().regex(/^[a-f0-9]{64}$/)).parse(JSON.parse(config));
  return Object.keys(admins).find((key) =>
    timingSafeEqual(digest, Buffer.from(admins[key]!, "hex")),
  );
}

const snapshot = z
  .object({ format: z.literal(1), records: z.array(record) })
  .strict()
  .refine(
    ({ records }) =>
      new Set(records.map((r) => r.item_no)).size === records.length &&
      new Set(records.map((r) => r.id)).size === records.length,
  );

async function read(file: string) {
  try {
    return snapshot.parse(JSON.parse(await readFile(file, "utf8"))).records;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
async function atomic(file: string, records: CatalogItem[]) {
  const tmp = file + "." + randomUUID() + ".pending";
  const handle = await open(tmp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(snapshot.parse({ format: 1, records })));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmp, file);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

export function catalogRoot() {
  return (
    process.env["STORE_CATALOG_STORAGE_PATH"] ||
    (process.env["NODE_ENV"] === "development" ? path.resolve(".data/store-catalog-dev") : "")
  );
}

export function readStoreCatalog(root = catalogRoot()) {
  if (!path.isAbsolute(root)) throw new Error("Catalog storage not configured");
  return read(path.join(root, "catalog.json"));
}

export function createCatalogHandler(
  root = catalogRoot(),
  credentials = process.env["STORE_CATALOG_ADMINS"] || "",
) {
  return catalogHandler(root, credentials);
}

// Both interfaces share one lock, revision check and atomic snapshot writer.
export function catalogHandler(
  root: string,
  credentials: string,
  lookup?: (itemNo: number) => Promise<{ item_no: number; internal_item_name: string } | null>,
) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const match = /^\/api\/store\/catalog(?:\/([^/]+)(?:\/(publish|hide))?)?$/.exec(url.pathname);
    if (!match) return fail(404, "المسار غير موجود");
    const [, , action] = match;
    const id = match[1];
    const method = request.method;
    try {
      if (!credentials || !path.isAbsolute(root)) return fail(503, "إدارة الكتالوج غير مهيأة");
      const actor = catalogAdminIdentity(request, credentials);
      if (!actor) return fail(403, "يلزم تفويض مسؤول الكتالوج");
      const file = path.join(root, "catalog.json");
      if (method === "GET" && !action) {
        const rows = await read(file);
        if (id) {
          const row = rows.find((r) => r.id === id);
          return row ? reply(200, row) : fail(404, "المنتج غير موجود");
        }
        const filter = url.searchParams.get("status");
        if (filter && !status.safeParse(filter).success) return fail(400, "حالة غير صالحة");
        return reply(200, {
          rows: rows
            .filter((r) => !filter || r.publish_status === filter)
            .sort(
              (a, b) =>
                a.display_order - b.display_order || a.store_name.localeCompare(b.store_name, "ar"),
            ),
        });
      }
      if (method !== (id && !action ? "PATCH" : "POST")) return fail(405, "الطريقة غير متاحة");
      let input: unknown;
      if (!action) {
        if (!request.headers.get("content-type")?.startsWith("application/json"))
          return fail(415, "يلزم JSON");
        try {
          input = await request.json();
        } catch {
          return fail(400, "بيانات غير صالحة");
        }
      }
      if (lookup && id && !request.headers.has("if-match")) return fail(428, "يلزم إصدار المنتج");
      if (lookup && action === "publish" && request.headers.get("x-review-confirmed") !== "true")
        return fail(400, "يلزم تأكيد المراجعة");
      if (lookup && !id) {
        const parsed = managedInput
          .extend({ item_no: identity.shape.item_no.max(2147483647) })
          .safeParse(input);
        if (!parsed.success) return fail(400, "بيانات غير صالحة");
        const item = await lookup(parsed.data.item_no);
        if (!item || item.item_no !== parsed.data.item_no) return fail(404, "الصنف غير موجود");
        input = { ...parsed.data, internal_item_name: item.internal_item_name };
      }
      if (lookup && id && !action && !managedInput.partial().safeParse(input).success)
        return fail(400, "بيانات غير صالحة");
      if (
        !lookup &&
        input &&
        typeof input === "object" &&
        ("image_refs" in input || "usage_instructions" in input)
      )
        return fail(400, "حقول غير مدعومة");
      await mkdir(root, { recursive: true });
      const lock = file + ".lock";
      try {
        await mkdir(lock);
      } catch {
        return fail(503, "تعذر قفل الكتالوج، حاول مجدداً");
      }
      try {
        const rows = await read(file);
        const previous = rows.find((r) => r.id === id);
        const now = new Date().toISOString();
        let next: CatalogItem;
        if (!id) {
          const parsed = createDraft.safeParse(input);
          if (!parsed.success) return fail(400, "تحقق من رقم الصنف والاسم والأسعار وبيانات المنتج");
          if (rows.some((r) => r.item_no === parsed.data.item_no))
            return fail(409, "رقم الصنف موجود في الكتالوج");
          next = {
            ...parsed.data,
            id: randomUUID(),
            publish_status: "draft",
            is_active: false,
            created_at: now,
            updated_at: now,
            created_by: actor,
            updated_by: actor,
            last_reviewed_at: null,
          };
        } else {
          if (!previous) return fail(404, "المنتج غير موجود");
          if (
            request.headers.has("if-match") &&
            request.headers.get("if-match") !== previous.updated_at
          )
            return fail(409, "تم تعديل المنتج، أعد فتحه");
          next = {
            ...previous,
            updated_by: actor,
            updated_at: new Date(
              Math.max(Date.now(), Date.parse(previous.updated_at) + 1),
            ).toISOString(),
          };
          if (action) {
            const publish = action === "publish";
            if (
              lookup &&
              publish &&
              (!next.category_id || !Object.hasOwn(storeCategories, next.category_id))
            )
              return fail(400, "اختر فئة متاحة للنشر");
            if (publish && (next.approved_store_price === null || !next.price_unit_label))
              return fail(400, "حدد سعر المتجر المعتمد ووحدته قبل النشر");
            next.publish_status = publish ? "published" : "hidden";
            next.is_active = publish;
            next.last_reviewed_at = next.updated_at;
          } else {
            const parsed = patch.safeParse(input);
            if (!parsed.success) return fail(400, "بيانات التعديل غير صالحة");
            // Changed marketing data needs a fresh publication decision.
            next = record.parse({
              ...next,
              ...parsed.data,
              is_active: false,
              publish_status:
                parsed.data.publish_status ??
                (previous.publish_status === "published" ? "draft" : previous.publish_status),
            });
            if (lookup) next.publish_status = "draft";
          }
        }
        if (rows.length) await atomic(file + ".bak", rows);
        await atomic(file, [...rows.filter((r) => r.id !== id), next]);
        return reply(id ? 200 : 201, next);
      } finally {
        await rmdir(lock);
      }
    } catch {
      return fail(503, "تعذرت قراءة الكتالوج أو حفظه");
    }
  };
}
export const handleCatalogRequest = createCatalogHandler();
