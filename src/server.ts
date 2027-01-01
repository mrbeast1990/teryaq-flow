import "./lib/error-capture";
import { handleCatalogRequest } from "./lib/storeCatalog.server";
import { handleStoreApiRequest } from "./lib/storeApi.server";
import { handleStoreAdminRequest } from "./lib/storeAdmin.server";

import { handleCompanyPaymentsRequest } from "./lib/companyPaymentsHandler.server";
import { handleAccountDirectoryRequest } from "./lib/accountDirectoryHandler.server";
import { handleItemDraftRequest } from "./lib/itemDraftHandler.server";
import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/api/store/admin/v1" || url.pathname.startsWith("/api/store/admin/v1/"))
        return handleStoreAdminRequest(request);
      if (url.pathname === "/api/store/v1" || url.pathname.startsWith("/api/store/v1/"))
        return handleStoreApiRequest(request);
      if (url.pathname === "/_flow/accounts") return await handleAccountDirectoryRequest(request);
      if (url.pathname === "/api/store/catalog" || url.pathname.startsWith("/api/store/catalog/"))
        return handleCatalogRequest(request);
      if (url.pathname === "/_flow/item-drafts") return await handleItemDraftRequest(request);
      if (url.pathname === "/api/company-payments") {
        return await handleCompanyPaymentsRequest(request);
      }

      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
};
