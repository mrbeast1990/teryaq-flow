# Store API v1 (server to server)

Use HTTPS from the trusted storefront backend only. Configure the existing
absolute `STORE_CATALOG_STORAGE_PATH` (see STORE_CATALOG_LOCAL.md) and a distinct
`STORE_API_V1_SECRET` on Flow and the storefront backend. Generate 32 random
bytes as lowercase hex using a secure generator, for example Node's
`randomBytes(32).toString("hex")` from `node:crypto`. Provision through a secret
manager, never in Git, logs, URLs, VITE variables or browser code. Rotate both
ends together. Do not reuse catalog administrator credentials.

Every request requires `Authorization: Bearer <secret>`. The credential
identifies the calling service, not a customer. The storefront backend must
verify the authenticated customer's approved status in Lovable Cloud before
returning protected prices to the browser. Do not proxy the API directly or
rely on browser checks. Bypass shared caching and use no-store on downstream
responses too.

- GET /api/store/v1/products returns `{"products":[...]}`. Optional
  `?category=<url-encoded category reference>` matches exactly. Order is
  ascending display order, then store name. No matches returns an empty list.
- GET /api/store/v1/products/:id returns `{"product":{...}}` by catalog UUID.

Only published, active records with an explicit approved price and unit qualify.
Example product:

```json
{"id":"9a8b07ec-0cc2-4ace-8abe-605348de4aad","name":"Example","description":"","category":"care","image_url":null,"price":12.5,"price_unit":"box","featured":false,"availability":{"status":"unknown"}}
```

Category and image may be null. Price is the approved retail value in LYD.
Unknown availability is not permission to sell. No quantities, checkout,
orders, or stock checks exist here.

All responses are private, no-store. Errors use `{"error":"..."}`: 401 missing
or invalid credential, 400 invalid category, 404 missing or non-visible product
or unknown route, 405 unsupported method, 503 missing configuration or unreadable
catalog. A missing catalog file represents an empty catalog, as in administration.
Before integration verify the HTTPS routing to Flow, configure the secret and
validate approval checks on the storefront backend. No production setup is included.
