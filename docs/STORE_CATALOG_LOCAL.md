# Store Catalog: local setup only

The staff page is `/store-catalog`. The catalog is initially empty and uses
manually entered, unverified item references. There is no Connector integration,
customer API, stock source, or accounting write path.

## Configuration

Supply the following **server process** environment variables before starting Node.

| Name | Value |
| --- | --- |
| `STORE_CATALOG_STORAGE_PATH` | Absolute directory outside any build or release directory, writable only by the local administrator/server account. |
| `STORE_CATALOG_ADMINS` | JSON object mapping administrator names to lowercase 64-character SHA-256 hex digests of random bearer tokens. |

The storage path defaults to `.data/store-catalog-dev` only when
`NODE_ENV=development`. With a production build, an explicit absolute path is
required. Missing configuration stops API access (503); invalid or missing
bearer credentials with valid configuration return 403. The HTML page returns
200 with a login form and does not include any catalog data.

Never put these variables in frontend code, VITE-prefixed variables, Git,
shared logs, or the production launcher. Administrator tokens must be high
entropy, not chosen passwords. The browser keeps the token in memory until
logout or reload. Every API call checks it server-side.

In a dedicated local PowerShell window, the administrator can generate their
own token and configure the environment for that process only:

```powershell
$env:STORE_CATALOG_STORAGE_PATH = Join-Path $env:LOCALAPPDATA 'TeryaqFlow\store-catalog-local'
New-Item -ItemType Directory -Force -Path $env:STORE_CATALOG_STORAGE_PATH | Out-Null
# Check the directory ACL before use. Do not grant broad access.
Get-Acl -LiteralPath $env:STORE_CATALOG_STORAGE_PATH | Format-List

$bytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
$token = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
$sha = [System.Security.Cryptography.SHA256]::Create()
try {
    $hash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($token))).Replace('-','').ToLowerInvariant()
} finally { $sha.Dispose() }
$env:STORE_CATALOG_ADMINS = @{ 'local-admin' = $hash } | ConvertTo-Json -Compress
# Copy the token locally into your password manager and use it in the login form.
Set-Clipboard -Value $token
Remove-Variable token,hash,bytes
```

Clear the clipboard after saving the token securely. These settings are not
permanent Windows environment variables. To restart in a new shell, retrieve
the original token from your password manager and recompute its digest (or
generate a replacement token and revoke the previous one). Keep the same
storage path. Multiple administrators can be configured with distinct tokens.
Changing the configured digest and restarting the local Node process revokes
the previous token; existing records are not changed.

## Isolated local launch

Do not rebuild the running production release in place. From the Flow project
directory, with its dependencies already installed, create a disposable build
directory without copying environment files or stored data:

```powershell
$checkout = (Get-Location).Path
$scratch = Join-Path $env:TEMP ('flow-catalog-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $scratch | Out-Null
foreach ($name in @('src','public','vite.config.ts','tsconfig.json','package.json','package-lock.json')) {
    Copy-Item -LiteralPath (Join-Path $checkout $name) -Destination $scratch -Recurse
}
New-Item -ItemType Junction -Path (Join-Path $scratch 'node_modules') -Target (Join-Path $checkout 'node_modules') | Out-Null
Push-Location $scratch
try {
    npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
    $env:NITRO_HOST = '127.0.0.1'
    $env:NITRO_PORT = '46287'
    node .output/server/index.mjs
} finally { Pop-Location }
```

Open http://127.0.0.1:46287/store-catalog and enter your provisioned token.
Use only this page during catalog-only testing. Do not expose this listener
through a tunnel. Stop the local process with Ctrl+C. Repeat the Node command
with the same environment and storage path to preserve catalog records.

## Storage behavior

The first successful draft save creates `catalog.json`. Later writes save the
previous snapshot to `catalog.json.bak` before replacing the primary file.
Both use exclusive temporary files, sync, and rename within the same directory.
A directory lock serializes writers; competing requests can receive 503
and should retry. A duplicate item number receives 409 once the first write
has completed. A failed backup stops the update. A corrupted primary file is
not silently overwritten; manual recovery from a verified backup is required.
After a process crash, inspect any stale lock only after verifying no writer
is running. Do not remove a live lock.

The backup is the immediately preceding snapshot, not an external backup
strategy. Local process restart and build-directory replacement preserve
records only when the same persistent path is used. Production storage,
authorization and deployment are deliberately not configured here.

## Tests

`node --test tests/storeCatalog.test.mjs` uses temporary directories and random
credentials. After an isolated build, set `CATALOG_TEST_BUILD` to the scratch
directory and run `node --test tests/storeCatalog.runtime.test.mjs` from the
project directory. This second test spawns and restarts its own loopback server,
blocks outbound fetch on that server, and uses temporary catalog data only.
