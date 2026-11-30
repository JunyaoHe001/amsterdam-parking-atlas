# Browser data schema (2.0)

`data/manifest.json` identifies every boundary file, compressed point/date index and spatial chunk with a SHA-256 checksum. Gzip files are fetched as bytes and decompressed with the browser DecompressionStream API. A current browser is required.

## Global index

Each source has `dictionary-rows-v1` data: `columns`, `dictionary`, `rows`, `source`, and `snapshot_date`. An index cell `["s", n]` references a string in `dictionary`; other values remain JSON numbers, booleans, objects or null. Each row is a source version, not a deduplicated object. It includes object and record IDs, representative coordinates, all five original BGT date fields, arrangement, capacity, 5 km RD chunk ID, fixed-vintage geographic labels, display repair flag, equivalence key and source polygon area.

## Spatial chunks

Each `*-<RD-grid>.json.gz` is a GeoJSON FeatureCollection in EPSG:4326. Every transferred spatial source row appears exactly once across the source chunks. `properties.source_attributes` preserves every transferred non-geometry source column, including original timestamp strings and collector UTC / Amsterdam / local-date variants. Municipal `properties.regimes` retains all transferred use-rule rows, joined by `parent_record_hash` and ordered by `regime_index`. Those rules are not separate parking units.

`geometry_repaired` flags original geometry or projection repairs. `projection_repaired` distinguishes the latter. The original geometry-valid flag, area and geometry-error fields stay in source_attributes. Geometry is a display derivative, not a replacement for the original WKB archive. Source coordinates are RD New (EPSG:28992).

## Temporal selection

Map record dates use `[tijdstip_registratie, eind_registratie)`. Object start and end dates use `[creation_date, termination_date)` and only geometry versions already registered by the selected Amsterdam-local midnight. Missing end dates mean no recorded end; invalid dates remain uncertain. The latest registration and national publication select the representative version deterministically, with record hash as final tie-breaker.

Equivalent feature rows share the same object and registration interval, object start/end dates and parking function and have topologically equal original geometries. These retain separate rows and source attributes, but count as one candidate footprint. Different candidate classes or invalid intervals are flagged. For the object-life view, candidate comparisons use the latest applicable registration interval, so earlier historical geometry does not create false overlap.

Municipal `versiedatum` is a dataset snapshot date. Empty `regimes.beginDatum` / `regimes.eindDatum` are not filled or treated as object dates. Daily rule times are not converted into object life spans.

## Geographical labels

Representative-point spatial joins assign current district, ward, neighbourhood and CBS 2024 postal labels. For municipal records, a matching official `buurtcode` takes precedence; ward and district codes follow that neighbourhood's official hierarchy. Unassigned locations are retained. Display boundaries have been simplified and historical boundary changes are not reconstructed.

No cross-source ID linkage, cross-ID continuity, physical replacement classification or causal identification is claimed by this release.
