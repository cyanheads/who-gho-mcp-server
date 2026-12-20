# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.5.1](changelog/0.5.x/0.5.1.md) — 2026-12-20

Cached decoded indicator search, exact dimension code lookups, and fixes for empty dimensions, decoded labels, continuation URIs, and availability guidance.

## [0.5.0](changelog/0.5.x/0.5.0.md) — 2026-12-13 · ⚠️ Breaking

WHO queries match overlapping periods, rank numeric observations and accept exact country labels. Replace two-letter country codes before upgrading.

## [0.4.1](changelog/0.4.x/0.4.1.md) — 2026-11-14

who_query_indicator_data adds data_source, spatial_type and spatial_codes filters and returns 25 rows by default; who_list_indicators reports offset, nextOffset and a paging notice; dimension value filters document the full prefixed codes.

## [0.4.0](changelog/0.4.x/0.4.0.md) — 2026-10-26 · ⚠️ Breaking

WHO health queries gain independent search terms, canonical metadata, positional dimension filters, bounded reads, and a comparison guide; request deadlines cover response bodies and retries.

## [0.3.6](changelog/0.3.x/0.3.6.md) — 2026-10-09

mcp-ts-core ^0.13.6 → ^0.13.14: tool errors now end with their reason and request ID, numeric strings, a lone string for a list field, and null optional fields are repaired before validation, the Docker image installs dependencies in a build-platform stage, and the MCP Registry HTTP entry now starts the HTTP transport.

## [0.3.5](changelog/0.3.x/0.3.5.md) — 2026-09-20

Adopts mcp-ts-core ^0.13.6 — upstream 5xx classification, caller cancellation, and argument rejection all move to the framework's own mapping, and the server declares stateless sessions.

## [0.3.4](changelog/0.3.x/0.3.4.md) — 2026-08-25

Adopts mcp-ts-core's SDK v2 migration (strict closed 2020-12 input schemas, error-envelope outputSchema, 2026-07-28 protocol support), pins Bun to 1.4.0, sets MCP_SESSION_MODE=stateless in .env.example, and fixes devcheck hard-failing on Bun 1.4's bun audit output shape.

## [0.3.3](changelog/0.3.x/0.3.3.md) — 2026-08-18

Sanitizes caller strings echoed back into tool and resource responses so an unpaired UTF-16 surrogate no longer breaks the JSON-RPC frame for strict clients.

## [0.3.2](changelog/0.3.x/0.3.2.md) — 2026-08-18

Fixes a lone UTF-16 surrogate in indicator_code or dimension burning the full retry budget on an unclassified URIError instead of failing fast with a declared reason.

## [0.3.1](changelog/0.3.x/0.3.1.md) — 2026-08-18

Internal only: adopts the framework's four-lane test scaffold (smoke, integration, fuzz alongside unit) plus a coverage script. No tool, resource, or source change. The new fuzz lane found a real defect, filed as #18 and left unfixed in this release.

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2026-08-18 · ⚠️ Breaking

Breaking: who_query_indicator_data renames spatialLabel to parentLocation and adds parentLocationCode — the field never held a name for the row's own spatial entity, only ever its parent WHO region; also fixes queryData() skipping classification of non-2xx responses that aren't OData error envelopes (#16).

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-08-18 · ⚠️ Breaking

Breaking: who_list_dimension_values and its resource cap at 500 values/call, blocking single-call retrieval of the GHO and DHSMICSGEOREGION dimensions; adds offset/parent_code paging (#14) and stops reporting ~1,300 valid indicators as not found in who_get_indicator_metadata (#11).

## [0.1.15](changelog/0.1.x/0.1.15.md) — 2026-08-18

who_query_indicator_data and who_search_indicators gain offset-based pagination and deterministic ordering (#8, #10, #13); year_from > year_to now rejected as a validation error and deterministic upstream query rejections fail fast instead of exhausting retries (#9, #12); @cyanheads/mcp-ts-core ^0.10.9 → ^0.11.5.

## [0.1.14](changelog/0.1.x/0.1.14.md) — 2026-06-20

@cyanheads/mcp-ts-core ^0.10.6 → ^0.10.9: devcheck gains a Dependency Specifiers check rejecting floating ranges, git-repo guards on git-dependent checks, and packaging validation extended to plugin marketplace manifests; framework skills re-synced.

## [0.1.13](changelog/0.1.x/0.1.13.md) — 2026-06-12

@cyanheads/mcp-ts-core ^0.9.21 → ^0.10.6: server identity fields, who_query_indicator_data enrichment (totalCount/truncated); MCPB bundle cleaner strips node_modules agent-docs; Dockerfile HEALTHCHECK + version label; skill sync

## [0.1.12](changelog/0.1.x/0.1.12.md) — 2026-06-04

Fix year=0 fabrication for time-independent GHO rows — DataRow.year is now optional, format() renders — placeholder when absent

## [0.1.11](changelog/0.1.x/0.1.11.md) — 2026-06-02

@cyanheads/mcp-ts-core ^0.9.16 → ^0.9.21: per-request log context fix, secret scrubbing in fetchWithTimeout, withRetry fail-fast on non-retryable errors; skill sync (api-mirror, orchestrations)

## [0.1.10](changelog/0.1.x/0.1.10.md) — 2026-05-30

enrichment adoption: search, list, and query tools now surface query echoes, result totals, applied-filter context, and empty-result guidance in a typed enrichment block

## [0.1.9](changelog/0.1.x/0.1.9.md) — 2026-05-28

mcp-ts-core ^0.9.9 → ^0.9.13: HTTP body cap (413 guard), session-init gate, quieter 401/403/400/404 logging, GET /mcp surfaces package keywords; skill sync

## [0.1.8](changelog/0.1.x/0.1.8.md) — 2026-05-24

Code simplification, mcp-ts-core ^0.9.7 → ^0.9.9, ambiguous_spatial_filter error code correction

## [0.1.7](changelog/0.1.x/0.1.7.md) — 2026-05-24

Fix OData error envelope crash and missing recovery hint on indicator_not_found

## [0.1.6](changelog/0.1.x/0.1.6.md) — 2026-05-23

Add hosted server endpoint — remotes block in server.json, public URL in README

## [0.1.5](changelog/0.1.x/0.1.5.md) — 2026-05-23

Metadata alignment: Dockerfile restored to oven/bun:1.3, scripts migrated from tsx to bun, .env.example restructured, tsx devDependency removed

## [0.1.4](changelog/0.1.x/0.1.4.md) — 2026-05-23

Sync canonical tagline across all metadata surfaces

## [0.1.3](changelog/0.1.x/0.1.3.md) — 2026-05-23

Tool description fixes and metadata sync to gold standard

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-05-23

Fix indicator name resolution and document region_codes aggregate behavior

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-05-23

Initial public release — WHO GHO MCP server, 6 tools and 2 resources for 3,059 Global Health Observatory indicators across 194 member states

## [0.1.0](changelog/0.1.x/0.1.0.md) — 2026-05-23

Initial release — WHO GHO MCP server with 6 tools and 2 resources for the Global Health Observatory OData API
