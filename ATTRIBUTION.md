# Attribution

Cycling App v0.6.4 is free, open-source software (MIT). It stands on the
following work — please keep these credits in any fork or redistribution.

## Map & geospatial data

- **OpenStreetMap contributors** — © OpenStreetMap contributors, licensed
  under the Open Database License (ODbL). Map tiles in the default view
  are OpenFreeMap styles built from OpenStreetMap data.
- **Singapore Open Data (data.gov.sg)** — NParks (Park Connector Network,
  parks & nature reserves, Rail Corridor), LTA (cycling paths, bike
  parking), NEA (2-hour weather forecast, air temperature, PM2.5,
  UV index). Used via the public data.gov.sg APIs; no API key required.
- **Photon (komoot)** — address search. Free public demo API built on
  OpenStreetMap data (ODbL); no API key required. Typed searches are
  sent to photon.komoot.io with no account or identity attached. The
  demo server is fair-use with no availability guarantee; if it is
  unreachable the app falls back to its local search only.
- **OneMap (Singapore Land Authority)** — address search, when
  configured. The official, authoritative Singapore address data
  (Singapore Open Data Licence). The app calls OneMap through a small
  Cloudflare Worker proxy (`workers/onemap-proxy/`) that holds the
  OneMap token server-side and refreshes it before it expires; the
  token never reaches the browser. Typed searches sent to the proxy
  carry no account or identity. When the proxy is not configured,
  address search uses Photon (above) instead.

## Basemap

- OpenFreeMap (Positron / dark styles), © OpenStreetMap contributors —
  free, no key required. CARTO basemaps (Positron / Dark Matter) are the
  fallback if an OpenFreeMap style fails to load. MapLibre GL JS is
  vendored locally (BSD-3-Clause, see `vendor/maplibre/`).

## Licence

This project is MIT-licensed (see `LICENSE`). Attribution above is a
condition of good faith, not a substitute for the licences of the
upstream data sources — check ODbL and the Singapore Open Data Licence
before redistributing derived datasets.
