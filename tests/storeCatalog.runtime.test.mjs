import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";

// Run only against an explicitly selected, isolated build, never the running Flow service.
const build = process.env.CATALOG_TEST_BUILD;
test(
  "built Flow catalog survives a real Node server restart",
  { skip: !build, timeout: 60000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "flow-catalog-runtime-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const token = randomBytes(32).toString("base64url");
    const configuration = JSON.stringify({
      fixture: createHash("sha256").update(token).digest("hex"),
    });
    const script = `
    import { Server } from "node:http";
    import { pathToFileURL } from "node:url";
    import { resolve } from "node:path";
    globalThis.fetch = () => { throw new Error("Outbound requests forbidden in catalog test"); };
    const listen = Server.prototype.listen;
    Server.prototype.listen = function () {
      this.once("listening", () => {
        console.log("CATALOG_TEST_PORT=" + this.address().port);
        process.stdin.once("data", () => {
          this.close();
          this.closeAllConnections();
          process.stdin.pause();
        });
      });
      return listen.call(this, { port: 0, host: "127.0.0.1" });
    };
    await import(pathToFileURL(resolve(".output/server/index.mjs")).href);
  `;
    let child;
    async function start() {
      child = spawn(process.execPath, ["--input-type=module", "-e", script], {
        cwd: resolve(build),
        env: {
          SystemRoot: process.env.SystemRoot,
          PATH: process.env.PATH,
          NODE_ENV: "production",
          STORE_CATALOG_STORAGE_PATH: directory,
          STORE_CATALOG_ADMINS: configuration,
        },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      const port = await new Promise((resolve, reject) => {
        let output = "";
        const timer = setTimeout(
          () => reject(new Error("Catalog server startup timed out")),
          15000,
        );
        child.stdout.on("data", (chunk) => {
          output += chunk;
          const match = /CATALOG_TEST_PORT=(\d+)/.exec(output);
          if (match) {
            clearTimeout(timer);
            resolve(match[1]);
          }
        });
        child.stderr.resume();
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once("exit", () => {
          clearTimeout(timer);
          reject(new Error("Catalog server exited"));
        });
      });
      return async (method, pathname, body, authorized = true) => {
        const response = await fetch("http://127.0.0.1:" + port + pathname, {
          method,
          headers: {
            "content-type": "application/json",
            ...(authorized ? { authorization: "Bearer " + token } : {}),
          },
          body: JSON.stringify(body),
        });
        const text = await response.text();
        assert.ok(!text.includes(token) && !text.includes(configuration), "No credential leakage");
        return { status: response.status, text, json: () => JSON.parse(text) };
      };
    }
    async function stop() {
      if (!child || child.exitCode !== null) return;
      const exited = once(child, "exit");
      child.stdin.end("stop");
      const timer = setTimeout(() => child.kill(), 5000);
      try {
        assert.equal((await exited)[0], 0);
      } finally {
        clearTimeout(timer);
      }
    }
    const api = "/api/store/catalog";
    try {
      let send = await start();
      const page = await send("GET", "/store-catalog");
      assert.equal(page.status, 200);
      assert.match(page.text, /رمز مسؤول الكتالوج/);
      assert.equal((await send("GET", api, undefined, false)).status, 403);
      assert.deepEqual((await send("GET", api)).json(), { rows: [] });
      const created = await send("POST", api, {
        item_no: 42,
        internal_item_name: "Fixture",
        store_name: "Fixture product",
        store_description: "Local only",
        approved_store_price: 12,
        price_unit_label: "box",
        publish_status: "draft",
      });
      assert.equal(created.status, 201);
      const draft = created.json();
      const url = api + "/" + draft.id;
      const original = await readFile(join(directory, "catalog.json"), "utf8");
      assert.deepEqual(JSON.parse(original).records, [draft]);
      const publish = await send("POST", url + "/publish");
      assert.equal(publish.status, 200);
      const published = publish.json();
      assert.equal(published.publish_status, "published");
      assert.equal(await readFile(join(directory, "catalog.json.bak"), "utf8"), original);
      await stop();
      send = await start();
      assert.deepEqual((await send("GET", url)).json(), published);
      const edited = await send("PATCH", url, { store_name: "Updated fixture" });
      assert.equal(edited.status, 200);
      assert.equal(edited.json().publish_status, "draft");
      assert.equal((await send("POST", url + "/publish")).status, 200);
      assert.equal((await send("POST", url + "/hide")).json().publish_status, "hidden");
      assert.equal((await send("GET", api)).json().rows.length, 1);
    } finally {
      await stop();
    }
  },
);
