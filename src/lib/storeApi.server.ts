import { timingSafeEqual } from "node:crypto";
import { customerVisible, readStoreCatalog, type CatalogItem } from "./storeCatalog.server.ts";

function reply(status: number, body: unknown) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Authorization",
      ...(status === 401 ? { "WWW-Authenticate": "Bearer" } : {}),
      ...(status === 405 ? { Allow: "GET" } : {}),
    },
  });
}

function product(row: CatalogItem) {
  return {
    id: row.id,
    name: row.store_name,
    description: row.store_description,
    category: row.category_id,
    image_url: row.image_url,
    price: row.approved_store_price,
    price_unit: row.price_unit_label,
    featured: row.featured,
    availability: { status: "unknown" },
  };
}

export async function handleStoreApiRequest(
  request: Request,
  secret = process.env["STORE_API_V1_SECRET"],
  loadCatalog = readStoreCatalog,
) {
  const unavailable = () => reply(503, { error: "unavailable" });
  if (!secret || !/^[a-f0-9]{64}$/.test(secret)) return unavailable();
  const token = /^Bearer ([a-f0-9]{64})$/i.exec(request.headers.get("authorization") ?? "");
  if (!token || !timingSafeEqual(Buffer.from(token[1]!), Buffer.from(secret)))
    return reply(401, { error: "unauthorized" });
  if (request.method !== "GET") return reply(405, { error: "method_not_allowed" });

  const url = new URL(request.url);
  const route = /^\/api\/store\/v1\/products(?:\/([^/]+))?$/.exec(url.pathname);
  const missing = () => reply(404, { error: "not_found" });
  if (!route) return missing();
  const id = route[1];
  const category = url.searchParams.get("category");
  if (
    category !== null &&
    (id || !category.trim() || url.searchParams.getAll("category").length > 1)
  )
    return reply(400, { error: "invalid_category" });
  try {
    const rows = (await loadCatalog()).filter(
      (row) => customerVisible(row) && row.approved_store_price !== null && row.price_unit_label,
    );
    if (id) {
      const row = rows.find((item) => item.id === id);
      return row ? reply(200, { product: product(row) }) : missing();
    }
    const products = rows
      .filter((row) => category === null || row.category_id === category)
      .sort(
        (a, b) =>
          a.display_order - b.display_order || a.store_name.localeCompare(b.store_name, "ar"),
      )
      .map(product);
    return reply(200, { products });
  } catch {
    return unavailable();
  }
}
