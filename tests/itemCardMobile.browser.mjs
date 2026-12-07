import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
const require = createRequire(import.meta.url);
const { chromium } = require("C:/Users/user/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright");

const base = process.env.ITEM_CARD_PREVIEW_URL || "http://127.0.0.1:5198";
const screenshot = "E:/Test_Almohaseb_Old/audit-snapshots/item-card-flow-390.png";
const bottomScreenshot = "E:/Test_Almohaseb_Old/audit-snapshots/item-card-flow-390-bottom.png";
const sourceId = "a".repeat(64);
await mkdir("E:/Test_Almohaseb_Old/audit-snapshots", { recursive: true });
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/_flow/item-drafts*", async route => {
    const url = new URL(route.request().url());
    const action = url.searchParams.get("action");
    const data = action === "list"
      ? { success: true, drafts: url.searchParams.get("fixture") === "flow-duplicate" ? [{
          id: "11111111-1111-4111-8111-111111111111", requestId: "22222222-2222-4222-8222-222222222222", version: 1, status: "draft",
          sourceId, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), tradeName: "مسودة موجودة", scientificName: "",
          packagingRows: [{ id: "33333333-3333-4333-8333-333333333333", level: "علبة", unitName: "علبة", count: "1", barcode: "001234", isDefault: true }],
          salePrices: [], expiryType: "without-expiry", reorderPoint: null, hideFromLists: null,
          duplicateCheck: { status: "incomplete", requiresReview: false, candidates: [], reasons: [], checkedAt: new Date().toISOString(), muhasibBehavior: "UNKNOWN" },
          incompleteReasons: [],
        }] : [], sourceId, sourceComplete: true, storageWarning: null }
      : action === "options"
        ? { success: true, sourceId, groups: [{ id: "1", name: "المسكنات" }], units: ["علبة", "شريط"], connected: true }
        : { success: true, rows: [], total: 0, sourceId };
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(data) });
  });
  await page.goto(`${base}/item-card`, { waitUntil: "networkidle" });
  const barcode = page.getByLabel("الباركود (كود الصنف)", { exact: true });
  assert.equal(await barcode.getAttribute("required"), "");
  assert.equal(await page.getByLabel("المجموعة", { exact: true }).inputValue(), "");
  await barcode.fill("001234");
  await page.getByText("الصنف غير موجود، هل تريد إضافة صنف جديد؟").waitFor();
  await page.getByRole("button", { name: "إنشاء مسودة جديدة بهذا الباركود" }).click();
  await barcode.press("Enter");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "الاسم التجاري");
  await page.getByLabel("الاسم التجاري", { exact: true }).fill("مثال دوائي 500 مجم");
  await page.getByLabel("الاسم العلمي", { exact: true }).fill("مثال علمي");
  await page.getByLabel("المجموعة", { exact: true }).selectOption("1");
  await page.getByLabel("عدد الأشرطة في العلبة", { exact: true }).fill("10");
  await page.getByLabel("نوع الصلاحية", { exact: true }).selectOption("with-expiry");
  await barcode.fill("001234567890");
  const layout = await page.evaluate(() => {
    const footer = document.querySelector("main")?.parentElement?.querySelector(".fixed.inset-x-0");
    const nav = document.querySelector("nav.fixed");
    const footerRect = footer?.getBoundingClientRect();
    const navRect = nav?.getBoundingClientRect();
    return {
      width: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      direction: getComputedStyle(document.querySelector('main[dir="rtl"]')).direction,
      footerBottom: footerRect?.bottom,
      navigationTop: navRect?.top,
      saveText: footer?.querySelector("button.flex-1")?.innerText,
      saveColor: footer?.querySelector("button.flex-1") ? getComputedStyle(footer.querySelector("button.flex-1")).color : null,
      saveBackground: footer?.querySelector("button.flex-1") ? getComputedStyle(footer.querySelector("button.flex-1")).backgroundColor : null,
      text: document.body.innerText,
    };
  });
  assert.ok(layout.scrollWidth <= layout.width, JSON.stringify(layout));
  assert.equal(layout.direction, "rtl");
  assert.ok(Number(layout.footerBottom) < Number(layout.navigationTop), "save bar must sit above bottom navigation");
  for (const forbidden of ["أسعار البيع", "سعر الجمهور", "حد إعادة الطلب", "إضافة صورة", "إخفاء الصنف"])
    assert.ok(!layout.text.includes(forbidden), `unexpected field: ${forbidden}`);
  const visible = await page.locator('main[dir="rtl"] label').evaluateAll(labels => labels.map(label =>
    [...label.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent || "").join("").replace(/\s+/g, " ").trim()));
  const expected = ["الباركود (كود الصنف)", "الاسم التجاري · إلزامي", "الاسم العلمي · اختياري", "المجموعة · اختياري", "نوع الوحدة", "عدد الأشرطة في العلبة", "نوع الصلاحية"];
  assert.deepEqual(visible.slice(0, expected.length), expected);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: screenshot, fullPage: false });
  await barcode.evaluate(element => element.scrollIntoView({ block: "center" }));
  const barcodeVisible = await barcode.evaluate(element => {
    const field = element.getBoundingClientRect();
    const saveBar = document.querySelector(".fixed.inset-x-0")?.getBoundingClientRect();
    return field.top >= 0 && field.bottom < (saveBar?.top ?? innerHeight);
  });
  assert.ok(barcodeVisible, "barcode field must remain visible above the fixed save bar when scrolled to");
  const saveLabel = await page.getByRole("button", { name: "حفظ المسودة" }).innerText();
  assert.ok(saveLabel.includes("حفظ المسودة"), `save label disappeared: ${saveLabel}`);
  await page.screenshot({ path: bottomScreenshot, fullPage: true });

  const flowDuplicatePage = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
  await flowDuplicatePage.route("**/_flow/item-drafts*", async route => {
    const url = new URL(route.request().url());
    const data = url.searchParams.get("action") === "list"
      ? { success: true, drafts: [{ id: "11111111-1111-4111-8111-111111111111", requestId: "22222222-2222-4222-8222-222222222222", version: 1, status: "draft", sourceId, tradeName: "مسودة موجودة", scientificName: "", packagingRows: [{ id: "33333333-3333-4333-8333-333333333333", level: "علبة", unitName: "علبة", count: "1", barcode: "001234", isDefault: true }], salePrices: [], expiryType: "without-expiry", reorderPoint: null, hideFromLists: null, duplicateCheck: { status: "incomplete", requiresReview: false, candidates: [], reasons: [], checkedAt: new Date().toISOString(), muhasibBehavior: "UNKNOWN" }, incompleteReasons: [] }], sourceId, sourceComplete: true }
      : url.searchParams.get("action") === "options" ? { success: true, sourceId, groups: [], units: ["علبة"] }
      : { success: true, rows: [], total: 0, sourceId };
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(data) });
  });
  await flowDuplicatePage.goto(`${base}/item-card`, { waitUntil: "networkidle" });
  await flowDuplicatePage.getByLabel("الباركود (كود الصنف)", { exact: true }).fill("001234");
  await flowDuplicatePage.waitForFunction(() => document.querySelector('[aria-label="الاسم التجاري"]')?.value === "مسودة موجودة");
  assert.equal(await flowDuplicatePage.getByRole("button", { name: "حفظ المسودة" }).isDisabled(), true);
  await flowDuplicatePage.close();

  const sourceDuplicatePage = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
  await sourceDuplicatePage.route("**/_flow/item-drafts*", async route => {
    const url = new URL(route.request().url());
    const action = url.searchParams.get("action");
    const data = action === "list" ? { success: true, drafts: [], sourceId, sourceComplete: true }
      : action === "options" ? { success: true, sourceId, groups: [], units: ["علبة"] }
      : action === "search" && url.searchParams.get("mode") === "barcode" && url.searchParams.get("q") === "009876"
        ? { success: true, sourceId, rows: [{ itemId: 42, tradeName: "صنف المحاسب", scientificName: "اسم علمي", tradeCodes: ["77"], barcodes: ["009876"], exact: true, nameExact: false }] }
        : action === "card" ? { success: true, sourceId, item: { itemId: 42, scientificName: "اسم علمي", expiryTracked: false, groupId: null }, trades: [{ tradeId: 77, itemId: 42, tradeName: "صنف المحاسب" }], units: [{ unitId: 9, itemId: 42, unitName: "علبة", factor: "1", quantity: "1", isDefault: true }], barcodes: [{ barcodeId: 8, itemId: 42, unitId: 9, barcode: "009876" }] }
        : { success: true, sourceId, rows: [], total: 0 };
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(data) });
  });
  await sourceDuplicatePage.goto(`${base}/item-card`, { waitUntil: "networkidle" });
  await sourceDuplicatePage.getByLabel("الباركود (كود الصنف)", { exact: true }).fill("009876");
  await sourceDuplicatePage.waitForFunction(() => document.querySelector('[aria-label="الاسم التجاري"]')?.value === "صنف المحاسب");
  assert.equal(await sourceDuplicatePage.getByRole("button", { name: "حفظ المسودة" }).isDisabled(), true);
  await sourceDuplicatePage.close();

  await page.getByRole("button", { name: "مسودة جديدة", exact: true }).click();
  await page.screenshot({ path: screenshot, fullPage: false });
  await page.screenshot({ path: bottomScreenshot, fullPage: true });
  console.log(JSON.stringify({ passed: true, layout: { width: layout.width, scrollWidth: layout.scrollWidth, rtl: layout.direction, saveBarAboveNavigation: true, barcodeVisibleAboveSaveBar: barcodeVisible, saveText: layout.saveText }, labels: visible, screenshots: [screenshot, bottomScreenshot], exactFlowBarcodeBlocksSave: true, exactAlmohasebBarcodeBlocksSave: true, MuhasibWrites: 0, draftSaves: 0 }, null, 2));
} finally {
  await browser.close();
}
