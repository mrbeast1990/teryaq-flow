# Store management v1

This is an HTTPS server-to-server contract. The Lovable backend must verify
the signed-in session and look up the manager role from its trusted authority
on **every** call, including reads, uploads and generation. Never forward
browser role claims, user IDs or authorization headers to Flow. The backend
should audit the actual manager and the affected revision; Flow records the
service identity only. Customer approval checks remain separate.

Configure the following on the server, not in frontend code:

- `STORE_ADMIN_V1_SECRET`: dedicated 32 random bytes encoded as 64 lowercase
  hex characters. Provision privately on Flow and the Lovable backend only.
  Never reuse the storefront or legacy administrator token. Do not log headers,
  put secrets in URLs or use VITE variables.
- `STORE_CATALOG_STORAGE_PATH`: the same absolute directory as the existing
  catalog and Store API. No new database. Preserve the existing credentials.
- `STORE_ADMIN_ACCOUNTING_SERVER` and `STORE_ADMIN_ACCOUNTING_DATABASE`:
  exact approved server and database strings returned by the local Connector
  status route. These are required for search, item reads and draft creation.
  Missing settings, a mismatch or a failed read returns 503.

Use `Authorization: Bearer <service-secret>` and `Content-Type: application/json`
for JSON writes. Responses are private, no-store. Do not cache or expose raw
responses to customers. Before deployment route this prefix to Flow, not the
generic Connector API, and verify authentication and cache behavior end to end.

## Routes under /api/store/admin/v1

| Route | Result |
| --- | --- |
| GET /items?q=term | `{items:[...]}`: name, listed barcode or item number |
| GET /items/:item_no | `{item: selection}` |
| GET /items/:item_no/stock | Same selection object, unwrapped |
| GET /categories | `{categories:{cosmetics,baby_supplies,vitamins_supplements}}` with Arabic labels |
| GET /products?status=draft | `{products:[...]}`, optional exact status: draft, published, hidden, coming_soon |
| GET /products/:id | `{product:...}` for review or preview, including drafts |
| POST /products | Create an inactive draft, 201 |
| PATCH /products/:id | Update editable fields, return to inactive draft |
| POST /products/:id/publish | Explicitly approve and publish, no body |
| POST /products/:id/hide | Hide without deleting, no body |

Product results contain the UUID, accounting item number and internal name,
editable fields, legacy image URL, publication status, active flag, revision
and unknown availability. No accounting prices, administrator identities,
suppliers or raw Connector responses. Create with `item_no` and `store_name`;
Flow resolves the internal name by exact item number. Editable fields:
`store_name`, `store_description`, `usage_instructions`, `category_id`,
`image_refs`, `approved_store_price`, `price_unit_label`, `featured` and
`display_order`. Price is manually approved in LYD. Never send a role, internal
name, reference price, status or arbitrary URL. Maximum JSON body 64 KiB.

For edits and both state changes send `If-Match` with the exact returned
`revision` string (unquoted). Publish also requires `X-Review-Confirmed: true`
after an explicit manager review of the current product, including the text,
images, price and unit. An approved category, price and unit are mandatory.
Do not send this header automatically on save. Handle 401 (invalid service
credential), 400 (invalid input or missing review), 404 (missing), 409 (stale
revision or duplicate), 413 (size), 415 (media type), 428 (missing revision)
and 503 (configuration, storage, lock or source failure). Reload on conflict,
never silently overwrite or retry publication with a fresh revision.

## Accounting limitations

Flow uses only local GET /api/status and GET /api/items/search?query=...
and checks the configured source before and after each lookup. Keep Connector
on the approved database during operations. These checks cannot prove identity
across a switch away and back; an atomic source identifier in the search
response would be required for that guarantee. Search is capped at 80 and
uses the Connector's selected name and barcode, not all alternate barcodes.
Exact detail lookup selects only the requested item number, not a fuzzy match.
Each item selection includes `item_no`, `internal_item_name`, `barcode`,
`unit_name`, `pack_size`, `reference_price` and `availability`. Use the
Connector's values without conversion. Show reference_price as «السعر المرجعي
من المحاسب» (maximum Charge_Value), never as the approved retail price.
Missing values are null. For known quantities, availability is
`{"status":"recorded","quantity":30,"formatted_quantity":"2 علبة + 6 وحدة","basis":"after_reservations_including_expired"}`.
Label this as recorded stock after reservations, including expired stock,
not sellable availability. Missing quantity returns `{"status":"unknown"}`;
failed source reads return 503. Catalog product responses and customer v1
remain unchanged. No reservations, orders or stock writes.

## Lovable-owned image and generation contracts

Store image bytes in a private Lovable-controlled bucket, never in Flow or
Git. After manager verification, validate a maximum of 5 MiB per image,
decode and re-encode JPEG, PNG or WebP, reject mismatched MIME, unsafe files
and oversized dimensions, strip metadata, and use immutable random object
keys. The backend must verify store ownership and successful validation before
submitting references or publishing. Send at most eight distinct keys in
`image_refs`, each `products/<32 lowercase hex digits>.<jpg|png|webp>`.
Flow validates syntax, not object ownership. No signed URLs or binary data.
Customer v1 retains its legacy image_url and does not expose private keys.
Customer image delivery needs a separately approved publication mechanism.

Two independent Lovable server actions, **not Flow endpoints**:

- `generateDescription({item_no, verified_facts, sources})` → `{store_description, review_required:true}`
- `generateUsageInstructions({item_no, verified_facts, sources})` → `{usage_instructions, review_required:true}`

Use only verified supplied facts and source references. If evidence is
insufficient, return an insufficient-evidence result, not guessed text.
Never invent indications, doses, durations, contraindications or treatment
advice. Keep each output editable, require human review, and save it only
through a draft write. No provider, automatic save or automatic publication
is configured in Flow.
