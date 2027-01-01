import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStoreAdminHandler, accountingSearch } from "../src/lib/storeAdmin.server.ts";
import { createCatalogHandler, readStoreCatalog } from "../src/lib/storeCatalog.server.ts";
import { handleStoreApiRequest } from "../src/lib/storeApi.server.ts";

const token = () => randomBytes(32).toString("hex");
const key = token(),
  legacy = token(),
  customer = token();
const admins = JSON.stringify({ owner: createHash("sha256").update(legacy).digest("hex") });
const base = "https://test.invalid/api/store/admin/v1";
const ref = "products/" + "a".repeat(32) + ".webp";
const input = {
  item_no: 42,
  store_name: "Product",
  store_description: "Description",
  usage_instructions: "Reviewed instructions",
  category_id: "cosmetics",
  image_refs: [ref],
  approved_store_price: 12,
  price_unit_label: "box",
  display_order: 2,
  featured: true,
};
const request = (path, method = "GET", body, revision, access = key, review = false) =>
  new Request(base + path, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: access ? "Bearer " + access : "",
      ...(revision ? { "if-match": revision } : {}),
      ...(review ? { "x-review-confirmed": "true" } : {}),
      "x-manager": "true",
      "x-user-id": "not-trusted",
    },
    body: JSON.stringify(body),
  });

test("service authorization is separate, fails closed and precedes Connector access", async () => {
  let reads = 0;
  const search = async () => {
    reads++;
    return [];
  };
  const handler = createStoreAdminHandler(tmpdir(), key, search, customer, admins);
  for (const access of ["", legacy, customer, token()]) {
    for (const path of ["/items?q=test", "/items/42/stock", "/products"]) {
      const result = await handler(request(path, "GET", undefined, undefined, access));
      assert.equal(result.status, 401);
      assert.match(result.headers.get("cache-control"), /no-store/);
    }
    assert.equal(
      (await handler(request("/products", "POST", input, undefined, access))).status,
      401,
    );
  }
  for (const secret of ["", "short", legacy, customer]) {
    const invalid = createStoreAdminHandler(tmpdir(), secret, search, customer, admins);
    assert.equal(
      (await invalid(request("/items?q=test", "GET", undefined, undefined, secret))).status,
      503,
    );
  }
  assert.equal(reads, 0);
});

test("search uses only fixed loopback reads, validates source and projects selection details", async () => {
  let db = "test";
  const fetcher = async (url, options) => {
    const u = new URL(url);
    assert.equal(u.origin, "http://127.0.0.1:3001");
    assert.equal(options.method, "GET");
    assert.equal(options.headers, undefined);
    const header = { success: true, profile: "almohaseb" };
    if (u.pathname === "/api/status")
      return Response.json({ ...header, connected: true, database: db, server: "fixture" });
    assert.equal(u.pathname, "/api/items/search");
    const q = u.searchParams.get("query");
    const rows = ["42", "00100", "صنف"].includes(q)
      ? [
          {
            itemId: 42,
            itemName: "صنف",
            barcode: "00100",
            currentQuantity: 30,
            rawQuantityInSmallUnits: 30,
            packSize: 12,
            packageQuantity: 2,
            remainingUnits: 6,
            formattedQuantity: "2 علبة + 6 وحدة",
            unitName: "علبة",
            purchasePrice: 5,
            supplier: "private",
            salePrice: 777,
          },
        ]
      : [];
    if (q === "42") rows.unshift({ ...rows[0], itemId: 142, currentQuantity: 7, salePrice: 1 });
    if (q === "44")
      rows.push({
        itemId: 44,
        itemName: "Unknown",
        barcode: null,
        currentQuantity: null,
        salePrice: null,
      });
    if (q === "45")
      rows.push({ itemId: 45, itemName: "Zero", barcode: null, currentQuantity: 0, salePrice: 0 });
    if (q === "46") return new Response("offline", { status: 503 });
    return Response.json({ ...header, rows });
  };
  const handler = createStoreAdminHandler(
    tmpdir(),
    key,
    accountingSearch(fetcher, "fixture", "test"),
    customer,
    admins,
  );
  const expected = {
    item_no: 42,
    internal_item_name: "صنف",
    barcode: "00100",
    unit_name: "علبة",
    pack_size: 12,
    reference_price: 777,
    availability: {
      status: "recorded",
      quantity: 30,
      formatted_quantity: "2 علبة + 6 وحدة",
      basis: "after_reservations_including_expired",
    },
  };
  for (const q of ["42", "00100", "صنف"]) {
    const r = await handler(request("/items?q=" + encodeURIComponent(q)));
    const { items } = await r.json();
    assert.deepEqual(items.at(-1), expected);
  }
  assert.deepEqual(await (await handler(request("/items/42"))).json(), { item: expected });
  assert.deepEqual(await (await handler(request("/items/42/stock"))).json(), expected);
  const unknown = await (await handler(request("/items/44/stock"))).json();
  assert.deepEqual(unknown.availability, { status: "unknown" });
  assert.equal(unknown.reference_price, null);
  const zero = await (await handler(request("/items/45/stock"))).json();
  assert.equal(zero.availability.quantity, 0);
  assert.equal(zero.reference_price, 0);
  assert.equal((await handler(request("/items/46/stock"))).status, 503);
  assert.equal((await handler(request("/items/43"))).status, 404);
  assert.equal((await handler(request("/items?q=%25"))).status, 400);
  assert.equal((await handler(request("/items/42", "POST"))).status, 405);
  db = "different";
  assert.equal((await handler(request("/items/42"))).status, 503);
  assert.equal((await handler(request("/products", "POST", input))).status, 503);
});

test("one catalog, strict writes, explicit reviews, stale edits and public compatibility", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "admin-store-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const old = createCatalogHandler(root, admins);
  const oldUrl = "https://test.invalid/api/store/catalog";
  const oldReq = (access, body) =>
    new Request(oldUrl, {
      method: body ? "POST" : "GET",
      headers: {
        authorization: "Bearer " + access,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  assert.equal((await old(oldReq(key))).status, 403);
  const legacyRow = await (
    await old(
      oldReq(legacy, {
        item_no: 99,
        store_name: "Existing",
        internal_item_name: "Old",
        reference_price: 88,
      }),
    )
  ).json();
  const handler = createStoreAdminHandler(
    root,
    key,
    async (q) =>
      q === "42"
        ? [
            {
              item_no: 42,
              internal_item_name: "Verified",
              barcode: null,
              availability: { status: "unknown" },
            },
          ]
        : [],
    customer,
    admins,
  );
  const call = async (path, method = "GET", body, revision, review = false) => {
    const res = await handler(request(path, method, body, revision, key, review));
    assert.match(res.headers.get("cache-control"), /no-store/);
    return [res.status, await res.json()];
  };
  assert.equal((await call("/categories"))[1].categories.baby_supplies, "مستلزمات الأطفال");
  assert.equal(
    (await call("/products", "POST", { ...input, store_description: "x".repeat(65536) }))[0],
    413,
  );
  assert.equal((await old(oldReq(legacy, input))).status, 400);
  for (const invalid of [
    { internal_item_name: "untrusted" },
    { reference_price: 10 },
    { publish_status: "published" },
    { approved_store_price: -1 },
    { image_refs: ["../a.jpg"] },
    { image_refs: [ref, ref] },
    { category_id: "coming_soon" },
    { image_url: "https://example.test/x" },
    { manager: true },
  ])
    assert.equal((await call("/products", "POST", { ...input, ...invalid }))[0], 400);
  assert.equal((await call("/products", "POST", { ...input, item_no: 43 }))[0], 404);
  const [status, created] = await call("/products", "POST", input);
  assert.equal(status, 201);
  const draft = created.product,
    path = "/products/" + draft.id;
  assert.equal(draft.internal_item_name, "Verified");
  assert.equal(draft.publish_status, "draft");
  assert.equal((await call("/products", "POST", input))[0], 409);
  assert.equal((await call(path, "PATCH", { item_no: 44 }, draft.revision))[0], 400);
  assert.equal((await call(path, "PATCH", { approved_store_price: 0 }))[0], 428);
  assert.equal((await call(path + "/publish", "POST", undefined, draft.revision))[0], 400);
  assert.equal((await call(path + "/publish", "POST", undefined, undefined, true))[0], 428);
  const published = (await call(path + "/publish", "POST", undefined, draft.revision, true))[1]
    .product;
  assert.equal(published.publish_status, "published");
  assert.deepEqual((await call("/products?status=published"))[1].products, [published]);
  const customerList = async () =>
    (
      await handleStoreApiRequest(
        new Request("https://test.invalid/api/store/v1/products", {
          headers: { authorization: "Bearer " + customer },
        }),
        customer,
        () => readStoreCatalog(root),
      )
    ).json();
  assert.deepEqual((await customerList()).products, [
    {
      id: draft.id,
      name: "Product",
      description: "Description",
      category: "cosmetics",
      image_url: null,
      price: 12,
      price_unit: "box",
      featured: true,
      availability: { status: "unknown" },
    },
  ]);
  const edits = await Promise.all(
    [13, 14].map((price) =>
      call(path, "PATCH", { approved_store_price: price }, published.revision),
    ),
  );
  assert.equal(edits.filter(([s]) => s === 200).length, 1);
  assert.ok(edits.some(([s]) => s === 409 || s === 503));
  const edited = (await call(path))[1].product;
  assert.equal(edited.publish_status, "draft");
  assert.equal(edited.is_active, false);
  assert.deepEqual(edited.image_refs, [ref]);
  assert.equal(edited.usage_instructions, input.usage_instructions);
  assert.deepEqual(await customerList(), { products: [] });
  assert.equal(
    (await call(path + "/publish", "POST", undefined, published.revision, true))[0],
    409,
  );
  const republished = (await call(path + "/publish", "POST", undefined, edited.revision, true))[1]
    .product;
  assert.equal((await call(path + "/hide", "POST"))[0], 428);
  assert.equal(
    (await call(path + "/hide", "POST", undefined, republished.revision))[1].product.publish_status,
    "hidden",
  );
  assert.deepEqual(await customerList(), { products: [] });
  assert.deepEqual(
    (await readStoreCatalog(root)).find((r) => r.id === legacyRow.id),
    legacyRow,
  );
  const list = (await call("/products"))[1];
  assert.doesNotMatch(
    JSON.stringify(list),
    /reference_price|created_by|updated_by|purchasePrice|supplier|owner/,
  );
  assert.equal((await old(oldReq(legacy))).status, 200);
  await writeFile(join(root, "catalog.json"), "broken");
  assert.equal((await call("/products"))[0], 503);
});
