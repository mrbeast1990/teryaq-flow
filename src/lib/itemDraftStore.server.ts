import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, unlink, rmdir } from "node:fs/promises";
import path from "node:path";
import { checkDuplicates, draftInputSchema, incompleteReasons, UNVERIFIED_ITEM_SOURCE, type BarcodeSource, type ItemDraft } from "./itemDrafts";

export const draftError = (code: string, message: string, status = 400) => Object.assign(new Error(message), { code, status });
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
type Record = { fingerprint: string; draft: ItemDraft };
export function createItemDraftStore(directory?: string, legacyRoot = path.join(process.cwd(), ".data", "item-drafts")) {
  const configured = directory || process.env['ITEM_DRAFTS_STORAGE_PATH'];
  const root = configured ? path.resolve(configured) : process.env['NODE_ENV'] === "production" ? null : path.join(process.cwd(), ".data", "item-drafts-dev");
  if (!directory) console.info(`[ItemDrafts] storage=${root || "DISABLED: ITEM_DRAFTS_STORAGE_PATH required"}; ${configured ? "configured" : "development-only fallback"}`);
  let warning: string | null = null;
  function location() {
    if (!root) throw draftError("STORAGE_NOT_CONFIGURED", "حفظ المسودات متوقف: اضبط ITEM_DRAFTS_STORAGE_PATH في إعدادات الخدمة", 503);
    if (configured && !path.isAbsolute(configured)) throw draftError("STORAGE_PATH_INVALID", "ITEM_DRAFTS_STORAGE_PATH يجب أن يكون مسارًا مطلقًا", 503);
    return root;
  }
  function validate(rows: unknown): Record[] {
    if (!Array.isArray(rows)) throw new Error("Invalid draft records");
    const requests = new Set<string>();
    for (const row of rows) {
      const d = row?.draft;
      if (!d || d.status !== "draft" || typeof row.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(row.fingerprint) || !Number.isInteger(d.version) || d.version < 1 || !d.id || !d.createdAt || !d.updatedAt || !d.duplicateCheck || !Array.isArray(d.incompleteReasons)) throw new Error("Invalid draft record");
      const { status, createdAt, updatedAt, duplicateCheck, incompleteReasons, ...input } = d;
      draftInputSchema.parse(input);
      if (requests.has(d.requestId)) throw new Error("Duplicate request record");
      requests.add(d.requestId);
    }
    return rows;
  }
  async function legacyRecords(): Promise<Record[]> {
    let names: string[];
    try { names = await readdir(legacyRoot); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
    return validate(await Promise.all(names.filter(name => /^[a-f0-9-]{36}\.json$/.test(name)).sort().map(async name => {
      const record = JSON.parse(await readFile(path.join(legacyRoot, name), "utf8")) as Record;
      if (!record.draft || record.draft.requestId + ".json" !== name || record.draft.status !== "draft" || !record.fingerprint)
        throw draftError("STORE_CORRUPT", "تعذر قراءة سجل المسودات؛ لم يُحفظ أي تغيير", 503);
      return record;
    })));
  }
  async function readSnapshot(file: string) {
    const data = JSON.parse(await readFile(file, "utf8"));
    if (data.format !== 1) throw new Error("Unsupported store format");
    return validate(data.records);
  }
  async function atomic(file: string, rows: Record[]) {
    const temporary = `${file}.${randomUUID()}.pending`;
    const handle = await open(temporary, "wx", 0o600);
    try {
      try { await handle.writeFile(JSON.stringify({ format: 1, records: rows })); await handle.sync(); } finally { await handle.close(); }
      if (canonical(await readSnapshot(temporary)) !== canonical(rows)) throw new Error("Snapshot verification failed");
      await rename(temporary, file);
    } finally { await unlink(temporary).catch(() => {}); }
  }
  async function records(): Promise<Record[]> {
    const file = path.join(location(), "item-drafts.json");
    try { return await readSnapshot(file); } catch (mainError) {
      try {
        const backup = await readSnapshot(file + ".bak");
        warning = "تعذر قراءة الملف الرئيسي؛ تم الرجوع إلى النسخة الاحتياطية. قد لا تتضمن آخر حفظ؛ راجع المسودات قبل التعديل.";
        return backup;
      } catch (backupError) {
        if ((mainError as NodeJS.ErrnoException).code !== "ENOENT" || (backupError as NodeJS.ErrnoException).code !== "ENOENT")
          throw draftError("STORE_CORRUPT", "ملف المسودات والنسخة الاحتياطية غير صالحين؛ الحفظ متوقف", 503);
        return [];
      }
    }
  }
  let initialized: Promise<void> | undefined;
  function initialize() {
    return initialized ||= exclusive(async () => {
      const old = await legacyRecords();
      if (!old.length) return;
      const current = await records();
      const byRequest = new Map(current.map(row => [row.draft.requestId, row]));
      for (const row of old) {
        const existing = byRequest.get(row.draft.requestId);
        if (existing && canonical(existing) !== canonical(row)) throw draftError("MIGRATION_CONFLICT", "تعارض محتوى أثناء ترحيل المسودات؛ لم تُحذف الملفات الأصلية", 503);
        if ([...byRequest.values()].some(r => r.draft.id === row.draft.id && r.draft.version === row.draft.version && canonical(r) !== canonical(row)))
          throw draftError("MIGRATION_CONFLICT", "تعارض إصدار المسودة أثناء الترحيل؛ الحفظ متوقف", 503);
        byRequest.set(row.draft.requestId, row);
      }
      if (byRequest.size !== current.length) {
        await persist(current, [...byRequest.values()]);
        const migrated = await records();
        if (migrated.length !== byRequest.size || old.some(row => canonical(migrated.find(r => r.draft.requestId === row.draft.requestId)) !== canonical(row)))
          throw draftError("MIGRATION_VERIFY_FAILED", "فشل التحقق من محتوى الترحيل", 503);
        console.info(`[ItemDrafts] migration verified: ${old.length} revisions; legacy files retained`);
      }
    }).catch(error => { initialized = undefined; throw error; });
  }
  async function persist(previous: Record[], next: Record[]) {
    const file = path.join(location(), "item-drafts.json");
    // Publish a verified backup first. A backup failure never replaces the main file.
    await atomic(file + ".bak", previous);
    await atomic(file, next);
  }
  function latest(rows: Record[]) {
    const byId = new Map<string, ItemDraft>();
    for (const { draft } of rows) if (!byId.has(draft.id) || byId.get(draft.id)!.version < draft.version) byId.set(draft.id, draft);
    return [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }
  async function exclusive<T>(fn: () => Promise<T>) {
    try { await mkdir(location(), { recursive: true }); } catch (error) { if ((error as {status?: number}).status) throw error; throw draftError("STORAGE_NOT_WRITABLE", "مسار المسودات غير قابل للكتابة؛ الحفظ متوقف دون استخدام مسار بديل", 503); }
    const lock = path.join(location(), ".save-lock");
    let locked = false;
    for (let i = 0; i < 60; i++) {
      try { await mkdir(lock); locked = true; break; }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw draftError("STORAGE_NOT_WRITABLE", "مسار المسودات غير قابل للكتابة؛ الحفظ متوقف", 503); await new Promise(resolve => setTimeout(resolve, 50)); }
    }
    // Fail closed after a crash; never steal a potentially live writer's lock.
    if (!locked) throw draftError("STORE_BUSY", "المخزن مشغول؛ أعد المحاولة بنفس الطلب", 503);
    try { return await fn(); } catch (error) { if ((error as {status?: number}).status) throw error; throw draftError("STORAGE_WRITE_FAILED", "تعذر حفظ المسودات أو نسخها احتياطيًا؛ لم يتم تأكيد الحفظ. تحقق من صلاحيات المسار والمساحة", 503); } finally { await rmdir(lock); }
  }
  return {
    storageWarning: () => warning,
    async list(source?: BarcodeSource) {
      await initialize();
      const drafts = latest(await records());
      // Rechecking returns review metadata only; no content, version or stored record is changed.
      return source ? drafts.map(draft => ({ ...draft, duplicateCheck: checkDuplicates(draft, drafts, source, new Date().toISOString()) })) : drafts;
    },
    async check(value: unknown, source: BarcodeSource) {
      await initialize();
      const input = draftInputSchema.parse(value);
      return checkDuplicates(input, latest(await records()), source, new Date().toISOString());
    },
    async save(value: unknown, source: BarcodeSource) {
      await initialize();
      const input = draftInputSchema.parse(value);
      const fingerprint = createHash("sha256").update(canonical(input)).digest("hex");
      return exclusive(async () => {
        const rows = await records();
        const replay = rows.find(row => row.draft.requestId === input.requestId);
        if (replay) {
          if (replay.fingerprint !== fingerprint) throw draftError("REQUEST_CONFLICT", "استُخدم معرّف الطلب لبيانات مختلفة", 409);
          return { draft: replay.draft, replayed: true };
        }
        const drafts = latest(rows);
        const current = drafts.find(row => row.id === input.id);
        if (input.id && (!current || current.version !== input.version || current.sourceId !== input.sourceId))
          throw draftError("VERSION_CONFLICT", "تغيرت المسودة؛ أعد فتح آخر إصدار قبل الحفظ", 409);
        if (source.sourceId !== null && input.sourceId !== UNVERIFIED_ITEM_SOURCE && source.sourceId !== input.sourceId)
          throw draftError("SOURCE_CHANGED", "تعذر إثبات مصدر البيانات؛ أعد فتح الصفحة", 409);
        const now = new Date().toISOString();
        const draft: ItemDraft = { ...input, id: current?.id || randomUUID(), version: input.version + 1, status: "draft",
          scientificName: input.scientificName.trim() ? input.scientificName : input.tradeName,
          createdAt: current?.createdAt || now, updatedAt: now,
          incompleteReasons: incompleteReasons(input), duplicateCheck: checkDuplicates(input, drafts, source, now) };
        await persist(rows, [...rows, { fingerprint, draft }]);
        return { draft, replayed: false };
      });
    },
  };
}
