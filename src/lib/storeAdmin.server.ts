import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  catalogAdminIdentity,
  catalogHandler,
  catalogRoot,
  storeCategories,
  type CatalogItem,
} from "./storeCatalog.server.ts";

const prefix = "/api/store/admin/v1";
const itemRow = z.object({
  itemId: z.number().int().positive().max(2147483647),
  itemName: z.string().trim().min(1).max(200),
  barcode: z.string().nullable(),
  currentQuantity: z.number().finite().nullish(),
  formattedQuantity: z.string().trim().min(1).nullish(),
  packSize: z.number().finite().positive().nullish(),
  unitName: z.string().trim().min(1).nullish(),
  salePrice: z.number().finite().nullish(),
});
const availability = { status: "unknown" } as const;

// Never forward caller headers or use the tracking endpoint (which includes people and movements).
export function accountingSearch(
  fetcher: typeof fetch = fetch,
  server = process.env["STORE_ADMIN_ACCOUNTING_SERVER"],
  database = process.env["STORE_ADMIN_ACCOUNTING_DATABASE"],
) {
  async function get(path: string) {
    const response = await fetcher("http://127.0.0.1:3001" + path, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json"))
      throw new Error("Connector unavailable");
    const result = await response.json();
    if (result.success !== true || result.profile !== "almohaseb")
      throw new Error("Invalid source");
    return result;
  }
  async function verifySource() {
    const status = await get("/api/status");
    if (status.connected !== true || status.server !== server || status.database !== database)
      throw new Error("Wrong accounting source");
  }
  return async (query: string) => {
    if (!server || !database) throw new Error("Accounting source not configured");
    await verifySource();
    const result = await get("/api/items/search?" + new URLSearchParams({ query }));
    const rows = z.array(itemRow).max(80).parse(result.rows);
    await verifySource();
    return rows.map((row) => ({
      item_no: row.itemId,
      internal_item_name: row.itemName,
      barcode: row.barcode,
      reference_price: row.salePrice ?? null,
      unit_name: row.unitName ?? null,
      pack_size: row.packSize ?? null,
      availability:
        row.currentQuantity == null
          ? availability
          : {
              status: "recorded" as const,
              quantity: row.currentQuantity,
              formatted_quantity: row.formattedQuantity ?? null,
              basis: "after_reservations_including_expired" as const,
            },
    }));
  };
}

function project(row: CatalogItem) {
  return {
    id: row.id,
    item_no: row.item_no,
    internal_item_name: row.internal_item_name,
    store_name: row.store_name,
    store_description: row.store_description,
    usage_instructions: row.usage_instructions ?? "",
    category_id: row.category_id,
    image_refs: row.image_refs ?? [],
    image_url: row.image_url,
    approved_store_price: row.approved_store_price,
    price_unit_label: row.price_unit_label,
    publish_status: row.publish_status,
    is_active: row.is_active,
    display_order: row.display_order,
    featured: row.featured,
    revision: row.updated_at,
    availability,
  };
}

function reply(status: number, body: unknown) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Authorization",
      ...(status === 401 ? { "WWW-Authenticate": "Bearer" } : {}),
    },
  });
}

export function createStoreAdminHandler(
  root = catalogRoot(),
  secret = process.env["STORE_ADMIN_V1_SECRET"],
  search = accountingSearch(),
  publicSecret = process.env["STORE_API_V1_SECRET"],
  legacy = process.env["STORE_CATALOG_ADMINS"],
) {
  const unavailable = () => reply(503, { error: "unavailable" });
  const missing = () => reply(404, { error: "not_found" });
  const invalid = () => reply(400, { error: "invalid_request" });
  const lookup = async (id: number) =>
    (await search(String(id))).find((row) => row.item_no === id) ?? null;
  const service = JSON.stringify({
    "store-admin-service": createHash("sha256")
      .update(secret ?? "")
      .digest("hex"),
  });
  const catalog = catalogHandler(root, service, lookup);
  return async (request: Request) => {
    try {
      if (!secret || !/^[a-f0-9]{64}$/.test(secret) || secret === publicSecret)
        return unavailable();
      const auth = request.headers.get("authorization") || "";
      const token = /^Bearer ([a-f0-9]{64})$/.exec(auth);
      if (!token || !timingSafeEqual(Buffer.from(token[1]!), Buffer.from(secret)))
        return reply(401, { error: "unauthorized" });
      if (legacy && catalogAdminIdentity(request, legacy)) return unavailable();
      const url = new URL(request.url);
      const path = url.pathname.slice(prefix.length);
      if (!url.pathname.startsWith(prefix + "/")) return missing();
      const method = request.method;
      const item = /^\/items\/([1-9]\d{0,9})(\/stock)?$/.exec(path);
      if (path === "/items" || item || path === "/categories") {
        if (method !== "GET") return reply(405, { error: "method_not_allowed" });
        if (path === "/items") {
          const q = url.searchParams.get("q")?.trim();
          if (
            !q ||
            q.length > 100 ||
            /[%_\[\]\x00-\x1f]/.test(q) ||
            url.searchParams.size !== 1 ||
            (q.length < 2 && !/^\d$/.test(q))
          )
            return invalid();
          return reply(200, { items: await search(q) });
        }
        if (url.search) return invalid();
        if (!item) return reply(200, { categories: storeCategories });
        const id = Number(item[1]);
        if (id > 2147483647) return invalid();
        const selected = await lookup(id);
        if (!selected) return missing();
        return reply(200, item[2] ? selected : { item: selected });
      }
      const product = /^\/products(?:\/([a-f0-9-]{36})(?:\/(publish|hide))?)?$/.exec(path);
      if (!product) return missing();
      const [, id, action] = product;
      if (id && !z.string().uuid().safeParse(id).success) return missing();
      if (
        url.search &&
        (id || method !== "GET" || url.searchParams.size !== 1 || !url.searchParams.get("status"))
      )
        return invalid();
      if (action && request.body) return invalid();
      if (method === "GET" && request.body) return invalid();
      const headers = new Headers({ authorization: auth });
      for (const field of ["if-match", "x-review-confirmed", "content-type"]) {
        const value = request.headers.get(field);
        if (value !== null) headers.set(field, value);
      }
      let body: string | undefined;
      if (request.body) {
        if (headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
          return reply(415, { error: "json_required" });
        headers.set("content-type", "application/json");
        const stream = request.body.getReader();
        const chunks: Uint8Array[] = [];
        let length = 0;
        for (;;) {
          const chunk = await stream.read();
          if (chunk.done) break;
          length += chunk.value.length;
          if (length > 65536) {
            await stream.cancel();
            return reply(413, { error: "too_large" });
          }
          chunks.push(chunk.value);
        }
        body = Buffer.concat(chunks).toString("utf8");
      }
      const target =
        "http://localhost/api/store/catalog" + path.slice("/products".length) + url.search;
      const result = await catalog(
        new Request(target, { method, headers, ...(body ? { body } : {}) }),
      );
      if (!result.ok)
        return reply(result.status, {
          error:
            (
              {
                400: "invalid_request",
                404: "not_found",
                405: "method_not_allowed",
                409: "conflict",
                413: "too_large",
                415: "json_required",
                428: "revision_required",
              } as Record<number, string>
            )[result.status] ?? "unavailable",
        });
      const data = await result.json();
      return reply(
        result.status,
        id || method === "POST" ? { product: project(data) } : { products: data.rows.map(project) },
      );
    } catch {
      return unavailable();
    }
  };
}

export const handleStoreAdminRequest = createStoreAdminHandler();
