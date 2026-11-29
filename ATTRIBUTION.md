# Attribution

Cycling App v0.1 is free, open-source software (MIT). It stands on the
following work — please keep these credits in any fork or redistribution.

## Reference project

- **JiaenLin/cycling-buddy-sg** — https://github.com/JiaenLin/cycling-buddy-sg
  - The routing concept (offline A* over a Singapore cycling graph),
    the NEA weather integration approach, the GPX-recording approach,
    and the idea of colour-coded PCN loops / Rail Corridor / LTA paths /
    bike-parking and bridge-underpass data were adapted from this project.
  - **Important, v0.1 honesty note:** the reference repository was cloned
    locally for inspection, but its files and code were **not copied** into
    this repository in v0.1. The datasets in `regions/sg/data/` are a
    small, original, curated starter dataset authored for this app
    (approximate centrelines / points), and the routing, weather and UI
    code in `js/` is original. A full, verified import of the reference
    project's official datasets is planned as a v0.1.1 step, with the
    reference project's licence terms honoured at that time. See the
    README "Known limitations" section.

## Map & geospatial data

- **OpenStreetMap contributors** — © OpenStreetMap contributors, licensed
  under the Open Database License (ODbL). Map tiles in the default view
  are CARTO basemaps built from OpenStreetMap data.
- **Singapore Open Data (data.gov.sg)** — NParks (Park Connector Network,
  parks & nature reserves, Rail Corridor), LTA (cycling paths, bike
  parking), NEA (2-hour weather forecast, air temperature, PM2.5,
  UV index). Used via the public data.gov.sg APIs; no API key required.

## Basemap

- CARTO basemaps (Positron / Dark Matter), © OpenStreetMap contributors,
  © CARTO — free for this use, no key required.

## Licence

This project is MIT-licensed (see `LICENSE`). Attribution above is a
condition of good faith, not a substitute for the licences of the
upstream data sources — check ODbL and the Singapore Open Data Licence
before redistributing derived datasets.
