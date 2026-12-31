import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleStoreApiRequest } from "../src/lib/storeApi.server.ts";
import { createCatalogHandler, readStoreCatalog } from "../src/lib/storeCatalog.server.ts";

const secret = randomBytes(32).toString("hex");
const base = "https://store.test/api/store/v1/products";
function send(load, suffix = "", token = secret, method = "GET", key = secret) {
  return handleStoreApiRequest(
    new Request(base + suffix, {
      method,
      headers: token ? { authorization: "Bearer " + token } : {},
    }),
    key,
    load,
  );
}

test("fail closed before storage access; never accept a query credential or writes", async () => {
  let reads = 0;
  const load = async () => {
    reads++;
    return [];
  };
  for (const token of ["", randomBytes(32).toString("hex"), "invalid"]) {
    const response = await send(load, "", token);
    assert.equal(response.status, 401);
    assert.match(response.headers.get("cache-control"), /no-store/);
  }
  assert.equal((await send(load, "?token=" + secret, "")).status, 401);
  assert.equal((await send(load, "", secret, "GET", "")).status, 503);
  for (const method of ["POST", "DELETE", "PATCH", "PUT"])
    assert.equal((await send(load, "", secret, method)).status, 405);
  assert.equal(reads, 0);
});

test("shared catalog, explicit projection, ordering, category and visibility on both routes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "store-api-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const adminToken = randomBytes(32).toString("base64url");
  const admin = createCatalogHandler(
    root,
    JSON.stringify({
      manager: createHash("sha256").update(adminToken).digest("hex"),
    }),
  );
  const load = () => readStoreCatalog(root);
  const write = async (suffix, body, method = "POST") => {
    const r = await admin(
      new Request("https://store.test/api/store/catalog" + suffix, {
        method,
        headers: { authorization: "Bearer " + adminToken, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    assert.ok(r.ok);
    return r.json();
  };
  assert.deepEqual(await (await send(load)).json(), { products: [] });
  const input = {
    item_no: 45,
    internal_item_name: "private",
    reference_price: 900,
    store_name: "Product",
    store_description: "Description",
    category_id: "care",
    approved_store_price: 12.5,
    price_unit_label: "box",
    display_order: 9,
    featured: true,
    image_url: "https://example.test/image.png",
  };
  const first = await write("", input);
  const second = await write("", { ...input, item_no: 46, display_order: 1, category_id: "other" });
  const draft = await write("", { ...input, item_no: 47 });
  const soon = await write("", { ...input, item_no: 48 });
  await write("/" + soon.id, { publish_status: "coming_soon" }, "PATCH");
  for (const row of [first, second]) await write("/" + row.id + "/publish");
  const file = join(root, "catalog.json");
  const snapshot = JSON.parse(await readFile(file, "utf8"));
  const inactive = { ...first, item_no: 49, id: randomUUID(), publish_status: "published" };
  snapshot.records.push(inactive);
  await writeFile(file, JSON.stringify(snapshot));
  const result = await send(load);
  assert.equal(result.status, 200);
  assert.match(result.headers.get("cache-control"), /no-store/);
  const expected = {
    id: first.id,
    name: "Product",
    description: "Description",
    category: "care",
    image_url: input.image_url,
    price: 12.5,
    price_unit: "box",
    featured: true,
    availability: { status: "unknown" },
  };
  assert.deepEqual(await result.json(), {
    products: [{ ...expected, id: second.id, category: "other" }, expected],
  });
  assert.deepEqual(await (await send(load, "?category=care")).json(), { products: [expected] });
  assert.deepEqual(await (await send(load, "/" + first.id)).json(), { product: expected });
  assert.equal((await send(load, "", adminToken)).status, 401);
  await write("/" + first.id + "/hide");
  for (const id of [draft.id, first.id, soon.id, inactive.id, randomUUID()])
    assert.equal((await send(load, "/" + id)).status, 404);
  assert.deepEqual(await (await send(load, "?category=care")).json(), { products: [] });
  await writeFile(file, "invalid");
  const failed = await send(load);
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "unavailable" });
});
