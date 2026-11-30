# Amsterdam Parking Space Evolution Map

A research demonstration by **Junyao He** for identifying registered parking spaces and tracing recorded change in Amsterdam. It combines official BGT histories, municipal parking records, open aerial imagery and several boundary levels. It illustrates data collection, version linkage, spatial processing and explicit treatment of dates for research on parking-space transformation.

## Map

The default view shows PDOK high-resolution aerial imagery, municipal **neighbourhoods (buurten)** and **parking units enabled**. The opening research-demo card is visible independently of the parking layer. Choose **Inspect parking records** to dismiss the guide, show the record summary and date controls, and zoom to postcode **1072**. **Reset view** restores the opening guide. Use **Inspect a street example** to return to the inspection area. Switch between BGT parking-area history and the municipal parking-bay snapshot. Date filters apply to BGT records; municipal records remain a dated snapshot. Click an object to inspect exact timestamps, all source versions, original transferred attributes and non-sensitive use rules. Shared links preserve map settings, including when parking is switched off; downloads contain representative records in the visible area.

City-scale points are spatially grouped for readability. Zooming in loads detailed polygons by 5 km RD grid. The map works with MapLibre GL and includes a Leaflet Canvas renderer for browsers without WebGL. Assets and data use relative URLs for GitHub Pages project paths.

## Data and interpretation

Collected on **30 November 2026**:

| Source | Transferred rows | Spatial unit |
| --- | ---: | --- |
| PDOK / Kadaster BGT history | 73,107 | Versions of parking-area objects and subsequent non-parking versions |
| Gemeente Amsterdam parking snapshot (27 November 2026) | 260,339 | Parking bay or group records |
| Municipal use rules | 40,258 | Rules joined to their parent record, not additional parking spaces |

**Registration dates are not verified construction, removal or intervention dates.** Record changes can reflect corrections, renumbering, splitting or merging. Cross-ID continuity and replacement land use have not been inferred. This is an identification and temporal-validation demo, not an estimate of parking policy effects or a complete historical census. Counts from BGT and municipal parking records are not interchangeable.

All transferred source rows, non-geometry columns, exact dates and non-sensitive use rules are retained in the compressed spatial files. Source geometry remains in the local research archive. Web geometry is repaired where required, simplified in EPSG:28992 metres and reprojected to EPSG:4326; repairs are flagged. No licence plates, free-text remarks, original full JSON or private collection databases are published.

The [data manifest](data/manifest.json) provides counts and checksums. The [processing report](data/processing-report.json) documents geometry and temporal quality. Current administrative boundaries and imagery do not change when a historical record date is chosen. PC4/PC6 are CBS 2024 statistical postal areas, clipped to the current municipality.

## Reproduce and verify

The application itself has no package installation or API-key requirement. Serve this directory with a static web server (for example `python -m http.server 8000`) and open its URL. It cannot load data through file URLs.

Run `npm run check` for source-row counts, checksums, exact timestamp preservation, linked-use-rule counts, UI defaults and date-selection regression tests.

To regenerate the browser derivative from the extracted review transfer, install `pyarrow`, `numpy`, `shapely>=2` and `pyproj`, then run:

```sh
python scripts/build_research_data.py /path/to/extracted_review_transfer
```

The input transfer is never modified. Processing uses metre-based topology-preserving simplification, checks every output polygon and preserves equivalent publication variants. The map draws one representative version per source object; it does not delete the alternatives from the data.

## Sources and attribution

- [PDOK / Kadaster BGT](https://api.pdok.nl/lv/bgt/ogc/v1): CC BY 4.0.
- [Gemeente Amsterdam parking records](https://api.data.amsterdam.nl/v1/docs/datasets/parkeervakken.html) and [municipal boundaries](https://api.data.amsterdam.nl/v1/docs/datasets/gebieden.html): public data; these endpoint pages do not specify a dataset licence.
- [CBS / PDOK postal statistical areas](https://www.pdok.nl/ogc-webservices/-/article/cbspostcode6): 2024, CC BY 4.0.
- PDOK / Beeldmateriaal Nederland aerial orthophotos: CC BY 4.0; imagery remains on the provider's tile service.
- ESA WorldCover Sentinel-2 composite: 2021, 10 m, CC BY 4.0.
- PDOK / Kadaster BRT topographic basemap; attribution appears on the map.

Third-party code and fonts retain their licences in `vendor/`. This repository is an independent research demo and is not affiliated with the City of Amsterdam, PDOK or a parking-transformation project.

[Junyao He — research and publications](https://junyaohe001.github.io/)
