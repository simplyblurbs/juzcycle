# OneMap proxy — Cloudflare Worker

Small, free, zero-server proxy between the JuzCycle app and OneMap's
search API. It exists for one reason: OneMap needs a token, and a
token must never go in client-side code. This Worker holds the OneMap
account login as secrets, fetches and refreshes the token itself, and
the app only ever calls `GET /search?q=...` on this Worker.

## Cost

$0. OneMap is free (account, tokens and searches — only a rate cap
applies), and Cloudflare Workers' free tier is 100,000 requests/day
with no credit card. If the app ever passed that in a day, the Worker
would pause until midnight UTC and the app's Photon fallback would
serve search meanwhile; the paid plan is $5/month, only if ever needed.

## Setup

1. Register a free OneMap account (email + password) at
   https://www.onemap.gov.sg/apidocs/register — confirm the email
   OneMap sends.

2. Install wrangler once (needs Node 18+):

   ```bash
   npm install -g wrangler
   wrangler login
   ```

3. From this folder, set the secrets (values are never written to
   any file — they live in Cloudflare, encrypted):

   ```bash
   wrangler secret put ONEMAP_EMAIL
   wrangler secret put ONEMAP_PASSWORD
   ```

4. Deploy:

   ```bash
   wrangler deploy
   ```

   That prints a URL like
   `https://juzcycle-onemap.<your-subdomain>.workers.dev`.

5. Point the app at it — one line in `config/regions.js`:

   ```js
   onemapProxy: 'https://juzcycle-onemap.<your-subdomain>.workers.dev',
   ```

   Empty string (`''`) means OneMap is disabled and the app behaves
   exactly as v0.4.0 (local results first, Photon second). Deploy the
   app as usual after changing it.

## How it works

- `GET /search?q=<text>&limit=5` → OneMap elastic search
  (`searchVal`, `returnGeom=Y`, `getAddrDetails=Y`, `pageNum=1`),
  token in the `Authorization` header (raw token, as OneMap's own
  search-docs example does — no `Bearer` prefix).
- Token: POST email + password to OneMap's `getToken` endpoint;
  valid **3 days**, does not renew itself. The Worker caches the
  token + expiry, refreshes proactively when under 1 hour is left,
  and retries once after a 401.
- Response is slimmed to `[{ name, address, road, postcode, lat, lon }]`
  (from OneMap's `SEARCHVAL` / `ADDRESS` / `ROAD_NAME` / `POSTAL` /
  `LATITUDE` / `LONGITUDE`, plus `BUILDING` where present).
- Safety: GET only; `q` must be 1–100 chars; CORS allows only
  `https://simplyblurbs.github.io` (plus `http://localhost:*` for
  testing); responses are `Cache-Control: no-store`; upstream 429s
  are passed through as-is; credentials and tokens are never logged
  or returned.

## If OneMap is down

The app treats this proxy as optional, exactly like Photon: if the
proxy is down, slow, throttled or returns bad JSON, the app falls
back silently to Photon, and to local-only search if Photon fails
too. Search never shows an error to the user.

## Testing without accounts

The token logic has no Cloudflare-only imports, so
`tests/verify.mjs` imports `worker.js` directly and exercises it
with mocked fetch (expiry handling, 401-retry, validation, CORS).
The browser harness mocks the proxy URL the same way it mocks
Photon.
