import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCatalogHandler, customerVisible } from "../src/lib/storeCatalog.server.ts";

const product = {
  item_no: 42,
  internal_item_name: "Internal",
  store_name: "Product",
  price_unit_label: "box",
  reference_price: 19,
  store_description: "Local fixture only",
  publish_status: "draft",
};
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "flow-catalog-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const token = randomBytes(32).toString("base64url");
  const admins = JSON.stringify({ staff: createHash("sha256").update(token).digest("hex") });
  const send = (method = "GET", suffix = "", body, key = token, config = admins) =>
    createCatalogHandler(
      dir,
      config,
    )(
      new Request("https://test.invalid/api/store/catalog" + suffix, {
        method,
        headers: {
          authorization: "Bearer " + key,
          "content-type": "application/json",
          "cf-access-authenticated-user-email": "staff",
        },
        body: JSON.stringify(body),
      }),
    );
  return Object.assign(send, { dir });
}
test("deny every staff operation without a valid credential or config", async (t) => {
  const send = await fixture(t);
  for (const [method, suffix] of [
    ["GET", ""],
    ["POST", ""],
    ["GET", "/x"],
    ["PATCH", "/x"],
    ["POST", "/x/publish"],
    ["POST", "/x/hide"],
  ]) {
    assert.equal((await send(method, suffix, undefined, "x".repeat(43))).status, 403);
  }
  assert.equal((await send("GET", "", undefined, undefined, "")).status, 503);
  assert.equal((await send("GET", "", undefined, "")).status, 403);
  assert.equal((await send("GET", "", undefined, undefined, "{}")).status, 403);
  assert.deepEqual(await (await send()).json(), { rows: [] });
});
test("validate identity, names and price; reject accounting fields and status injection", async (t) => {
  const send = await fixture(t);
  for (const invalid of [
    { item_no: 0 },
    { store_name: "  " },
    { approved_store_price: -1 },
    { purchase_cost: 5 },
    { stock: 1 },
    { publish_status: "published" },
  ]) {
    assert.equal((await send("POST", "", { ...product, ...invalid })).status, 400);
  }
});
test("one durable record even for competing creates", async (t) => {
  const send = await fixture(t);
  const results = await Promise.all([send("POST", "", product), send("POST", "", product)]);
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.ok(results.some((r) => [409, 503].includes(r.status)));
  assert.equal((await send("POST", "", product)).status, 409);
  assert.equal((await (await send()).json()).rows.length, 1);
});
test("explicit approved pricing, review, publication, re-edit and hide", async (t) => {
  const send = await fixture(t);
  const draft = await (await send("POST", "", product)).json();
  const path = "/" + draft.id;
  assert.equal(draft.approved_store_price, null);
  assert.equal(draft.reference_price, 19);
  assert.equal(draft.created_by, "staff");
  assert.equal(customerVisible(draft), false);
  assert.equal((await send("POST", path + "/publish")).status, 400);
  assert.equal(
    (await send("PATCH", path, { approved_store_price: 12, price_unit_label: null })).status,
    200,
  );
  assert.equal((await send("POST", path + "/publish")).status, 400);
  for (const data of [
    { approved_store_price: -1 },
    { store_name: "" },
    { item_no: 99 },
    { is_active: true },
    { reference_price: 2 },
  ]) {
    assert.equal((await send("PATCH", path, data)).status, 400);
  }
  const soon = await (
    await send("PATCH", path, {
      approved_store_price: 12,
      price_unit_label: "box",
      publish_status: "coming_soon",
    })
  ).json();
  assert.equal(customerVisible(soon), false);
  assert.equal((await (await send("GET", "?status=coming_soon")).json()).rows.length, 1);
  const live = await (await send("POST", path + "/publish")).json();
  assert.equal(customerVisible(live), true);
  assert.equal(live.approved_store_price, 12);
  assert.equal(customerVisible({ ...live, is_active: false }), false);
  for (const publish_status of ["draft", "coming_soon", "hidden"])
    assert.equal(customerVisible({ ...live, publish_status }), false);
  const edited = await (await send("PATCH", path, { featured: true })).json();
  assert.equal(edited.publish_status, "draft");
  assert.equal(edited.approved_store_price, 12);
  assert.equal((await send("POST", path + "/publish")).status, 200);
  assert.equal((await send("POST", path + "/hide")).status, 200);
  assert.equal((await send("DELETE", path)).status, 405);
  assert.equal((await (await send("GET", path)).json()).publish_status, "hidden");
});

test("persistent snapshot and backup contain exact revisions; failed backup leaves main unchanged", async (t) => {
  const send = await fixture(t);
  const created = await send("POST", "", { ...product, approved_store_price: 12 });
  assert.equal(created.status, 201);
  const draft = await created.json();
  const main = join(send.dir, "catalog.json");
  const backup = main + ".bak";
  const original = await readFile(main, "utf8");
  assert.deepEqual(JSON.parse(original), { format: 1, records: [draft] });
  const response = await send("PATCH", "/" + draft.id, { store_description: "Updated" });
  assert.equal(response.status, 200);
  const edited = await response.json();
  assert.equal(await readFile(backup, "utf8"), original);
  const current = await readFile(main, "utf8");
  assert.deepEqual(JSON.parse(current).records, [edited]);
  assert.deepEqual((await readdir(send.dir)).sort(), ["catalog.json", "catalog.json.bak"]);
  // Force a filesystem rename failure without touching the current snapshot.
  await rm(backup);
  await mkdir(backup);
  assert.equal((await send("PATCH", "/" + draft.id, { featured: true })).status, 503);
  assert.equal(await readFile(main, "utf8"), current);
  assert.deepEqual((await readdir(send.dir)).sort(), ["catalog.json", "catalog.json.bak"]);
});
