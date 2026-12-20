# WHO GHO MCP Server — Design

## MCP Surface

### Tools

| Name | Description | Key Inputs | Annotations |
|:-----|:------------|:-----------|:------------|
| `who_search_indicators` | Search the indicator catalog by independently matched words in indicator names, with exact-code fallback when names have no matches. | `query`, `limit`, `offset` | `readOnlyHint: true` |
| `who_list_indicators` | List indicators with optional pagination. Use for browsing when you don't have a keyword, or to page through the full catalog. | `limit`, `offset` | `readOnlyHint: true` |
| `who_get_indicator_metadata` | Resolve canonical names, observation availability and dimension types. Inspect rows for dimension positions. Process 10 entries per call with continuation. | `indicator_codes` | `readOnlyHint: true` |
| `who_query_indicator_data` | Query one indicator with spatial, temporal, sex, and positional dimension filters. Return observations with sparse coordinates and uncertainty bounds preserved. | `indicator_code`, spatial codes, `spatial_type`, `spatial_codes`, years, `sex`, `dim1_value`, `dim2_value`, `dim3_value`, `data_source`, `sort`, `limit`, `offset` | `readOnlyHint: true` |
| `who_list_dimension_values` | List valid codes and labels for a dimension type (COUNTRY, REGION, SEX, WORLDBANKINCOMEGROUP, AGEGROUP, etc.), or resolve specific observation codes with `codes`. Use to discover valid filter values or resolve coded row fields. | `dimension`, `codes`, `parent_code`, `limit`, `offset` | `readOnlyHint: true` |
| `who_list_dimensions` | List all dimension type codes and titles available in the GHO API. Use to discover valid dimension codes for `who_list_dimension_values`. | _(none)_ | `readOnlyHint: true` |

### Resources

| URI Template | Description | Pagination |
|:-------------|:------------|:-----------|
| `who://indicator/{indicatorCode}/metadata` | Full name, observation availability and supported dimensions for one indicator. | No |
| `who://dimension/{dimensionCode}/values` | First 100 valid values for a dimension type. | First page |
| `who://dimension/{dimensionCode}/values{?limit,offset}` | An explicit dimension-values page. | Yes |
| `who://dimension/{dimensionCode}/values{?limit,offset,parentCode}` | A page narrowed to one parent. | Yes |
| `skill://{+path}` | Published calling-agent skill files. | No |

**Tool coverage note:** `who_list_dimensions` covers the dimension type catalog. `who_list_dimension_values` covers per-dimension values. Both data surfaces are reachable via tools — resources are supplementary.

### Published skill

`skills/who-gho-guide/SKILL.md` carries positional dimension discovery and completeness gates for country/aggregate comparisons. It is delivered through plugin installs, npm, Docker, and MCPB. `createApp({ skills: 'skills' })` also advertises `io.modelcontextprotocol/skills`, adds `skills/list`, `skills/get`, and `resources/directory/read`, lists the skill in `resources/list`, and registers `skill://{+path}`. This adds a skill resource without adding a tool or prompt.

### Prompts

None. This server is purely data-oriented — no recurring interaction patterns warrant a prompt template.

---

## Overview

Read-only MCP server exposing the WHO Global Health Observatory (GHO) API. Gives agents structured access to over 3,000 global health indicators covering 194 WHO member states: life expectancy, disease prevalence, immunization coverage, nutrition, mortality, health systems capacity, and SDG health targets.

Primary use case is the find-then-query workflow: search/browse indicators → get metadata to understand available dimensions → query data with country/year/sex filters. Complements CDC (US-only) by providing the global view.

---

## Requirements

- Read-only. No authentication required.
- Covers the GHO OData API at `https://ghoapi.azureedge.net/api/`
- Search and browsing cover over 3,000 indicators. Read `totalCount` for the current catalog size.
- Data rows have: `SpatialDim` (country/region code), `TimeDim` (year), `Dim1`/`Dim2`/`Dim3` (dimensions like SEX, AGEGROUP), `NumericValue`, `Low`/`High` (uncertainty interval), `Value` (formatted string), `Comments`
- Key spatial filter types: `COUNTRY` (WHO country codes, including historical entries), `REGION` (WHO regions: AFR, AMR, EMR, EUR, SEAR, WPR), `WORLDBANKINCOMEGROUP` (WB_HI, WB_LMI, WB_LI, WB_UMI, WB_MI), `GLOBAL`
- Key cross-dimension: SEX (SEX_BTSX, SEX_FMLE, SEX_MLE), AGEGROUP, WORLDBANKINCOMEGROUP
- OData $filter supports: `eq`, `in()`, `contains()`, `and`, `or`, `ge`, `le`, `gt`, `lt`
- OData $select, $orderby, $top, $skip, $count all work
- Invalid indicator code → HTTP 404 (empty body). Invalid filter value → HTTP 200 with empty `value` array. Invalid dimension code in `/DIMENSION/{code}/DimensionValues` → HTTP 200 with empty `value` array (not a 404); `GET /DIMENSION/{code}` separates existing empty dimensions like `COUNTY` (HTTP 200) from unknown codes (HTTP 404).
- Unknown indicator code in `/IndicatorDimension?$filter=IndicatorCode eq '...'` → HTTP 200 with empty `value` array (not a 404). Resolve existence separately against the Indicator catalog; a valid catalog entry can have no dimension listing.
- `UNREGION`, `UNSDGREGION`, `WORLDBANKREGION`, `GBDREGION`, `UNICEFREGION`, and `MGHEREG` are additional `SpatialDimType` values present in real data rows (e.g., numeric UN region codes like `"513"` for `UNREGION`). They are reachable through `spatial_type` (optionally narrowed with `spatial_codes`) and also appear in unfiltered results.
- Some indicators carry a `DataSourceDimType` / `DataSourceDim` coordinate (`DATASOURCE` / `DATASOURCE_*`): estimates from different surveys for the same country, year, and sex are separate rows with identical other coordinates. `data_source` selects one.
- Metadata lists dimension types without positions. Inspect returned `dim1Type`/`dim1`, `dim2Type`/`dim2`, and `dim3Type`/`dim3` pairs before selecting positional filters. For example, `MORT_100` rows can carry SEX, AGEGROUP, and CHILDCAUSE in positions 1, 2, and 3. Missing coordinates remain absent.
- No official rate limit documented. Public API, generous limits observed in practice.

---

## Services

| Service | Wraps | Used By |
|:--------|:------|:--------|
| `GhoService` | GHO OData API (`ghoapi.azureedge.net/api/`) | All tools and resources |

---

## Config

| Env Var | Required | Description |
|:--------|:---------|:------------|
| `GHO_BASE_URL` | No | Override the GHO API base URL. Defaults to `https://ghoapi.azureedge.net/api/`. |
| `GHO_REQUEST_TIMEOUT_MS` | No | Service-operation deadline covering attempts, body reads, retries, and backoff. Default `30000` milliseconds. |
| `GHO_CLAMP_LIMITS` | No | With the default `true`, page limits above 1,000 clamp with a notice, including both paged dimension resources. Metadata processes 10 codes and dimension-value `codes` processes 25 entries, each with continuation. Set `false` to advertise and enforce the maxima. |

No API key needed. No auth config needed.

---

## Implementation Order

1. Config (`src/config/server-config.ts`) — base URL + timeout
2. `GhoService` — OData fetch helpers, shared URL builder, retry/timeout wiring
3. `who_list_dimensions` — simplest, pure GET on `/DIMENSION`
4. `who_list_dimension_values` — GET on `/DIMENSION/{code}/DimensionValues`
5. `who_search_indicators` / `who_list_indicators` — GET on `/Indicator` with OData filter/skip
6. `who_get_indicator_metadata` — catalog, dimension and observation-count lookups
7. `who_query_indicator_data` — the main data tool, builds OData $filter from inputs
8. Resources (`who://indicator/…` and `who://dimension/…`)

Each step is independently testable against the live API.

---

## Domain Mapping

The GHO OData API has a clear three-layer model:

| Layer | Endpoint | Notes |
|:------|:---------|:------|
| **Indicator catalog** | `GET /Indicator` | Returns `IndicatorCode`, `IndicatorName`, `Language`. `who_search_indicators` loads the full catalog (`$count=true&$orderby=IndicatorCode`, no `$top`) into a 1-hour in-memory decoded/NFKC cache for local word matching; `who_list_indicators` and metadata `indicatorCode` lookups query `/Indicator` upstream with `$count=true`. |
| **Dimension catalog** | `GET /DIMENSION` | List of all dimension type codes and titles (`Code`, `Title`). No nav property on this endpoint — use the separate DimensionValues endpoint. |
| **Dimension values** | `GET /DIMENSION/{code}/DimensionValues` | Valid values for one dimension type. Fields: `Code`, `Title`, `ParentDimension`, `Dimension`, `ParentCode`, `ParentTitle`. Unknown codes and existing empty dimensions (e.g. `COUNTY`) both return HTTP 200 with an empty `value` array; `GET /DIMENSION/{code}` distinguishes them (HTTP 404 vs 200). `Title` and `ParentTitle` decode HTML entities once while codes stay raw. |
| **Indicator data** | `GET /{IndicatorCode}` | Each indicator is its own OData entity set. Full row schema: see below. Supports all OData query options. |
| **Indicator → Dimensions** | `GET /IndicatorDimension?$filter=IndicatorCode eq '...'` | Which dimensions a given indicator actually uses (e.g., WHOSIS_000001 uses COUNTRY, REGION, YEAR, SEX, WORLDBANKINCOMEGROUP, PUBLISHSTATE). Returns HTTP 200 with empty `value` array for unknown codes — not a 404. Fields: `IndicatorCode`, `Language`, `Dimension`, `DimensionName`. |

**Data row schema** (all indicators share this structure):

| Field | Type | Notes |
|:------|:-----|:------|
| `Id` | int | Row ID |
| `IndicatorCode` | string | e.g. `WHOSIS_000001` |
| `SpatialDimType` | string | `COUNTRY`, `REGION`, `WORLDBANKINCOMEGROUP`, `GLOBAL`, `UNREGION`, `UNSDGREGION`, `WORLDBANKREGION`, `GBDREGION`, `UNICEFREGION`, `MGHEREG`, etc. |
| `SpatialDim` | string | e.g. `JPN`, `AFR`, `WB_HI`, `"30"` (numeric string for UNREGION) |
| `TimeDimType` | string | `YEAR` |
| `TimeDim` | int? | WHO reference year, which can be the end of a multi-year period |
| `ParentLocationCode` | string? | WHO region code when `SpatialDimType=COUNTRY` |
| `ParentLocation` | string? | WHO region name |
| `Dim1Type` / `Dim1` | string? | First cross-cutting dimension type + value. SEX is consistently `Dim1Type` when present (e.g. `SEX` / `SEX_BTSX`). |
| `Dim2Type` / `Dim2` | string? | Second cross-cutting dimension. AGEGROUP appears here when the indicator also uses SEX as Dim1. Other types (ENVCAUSE, etc.) also appear as Dim2. |
| `Dim3Type` / `Dim3` | string? | Third cross-cutting dimension (rare) |
| `DataSourceDimType` / `DataSourceDim` | string? | Data-source coordinate on indicators that publish estimates from several sources (e.g. `DATASOURCE` / `DATASOURCE_NLIS_312831`). Returned as `dataSourceDimType` / `dataSourceDim`; filtered with `data_source`. |
| `NumericValue` | decimal? | Machine-readable value |
| `Low` / `High` | decimal? | Uncertainty interval bounds |
| `Value` | string? | Formatted display value, e.g. `"84.5 [84.5-84.5]"` |
| `Comments` | string? | Data source notes |
| `Date` | datetime | WHO may return this record timestamp with full rows. The tools omit it from their output. |
| `TimeDimensionValue` | string? | Published label, e.g. `"2010-2017"`. Exposed as `period` when distinct from `year`. |
| `TimeDimensionBegin` / `TimeDimensionEnd` | datetime? | Used in the overlap filter. Keep WHO’s calendar year when a timestamp includes a time zone. |

---

## Workflow Analysis

### Workflow: Find and compare life expectancy across countries

| # | Tool | Purpose |
|:--|:-----|:--------|
| 1 | `who_search_indicators` | `query: "life expectancy"` → returns `WHOSIS_000001`, `WHOSIS_000002`, etc. |
| 2 | `who_get_indicator_metadata` | `indicator_codes: ["WHOSIS_000001"]` → confirms observation availability and that SEX and COUNTRY dimensions are valid |
| 3 | `who_query_indicator_data` | `indicator_code: "WHOSIS_000001"`, `country_codes: ["JPN","USA","BRA"]`, `year_from: 2020`, `sex: "SEX_BTSX"` |

### Workflow: Country health profile

| # | Tool | Purpose |
|:--|:-----|:--------|
| 1 | `who_list_dimension_values` | `dimension: "COUNTRY"` → resolves the WHO code for the target country |
| 2 | Multiple `who_query_indicator_data` calls | Different indicators for same country/year range |

### Workflow: Regional comparison (income group)

| # | Tool | Purpose |
|:--|:-----|:--------|
| 1 | `who_list_dimension_values` | `dimension: "WORLDBANKINCOMEGROUP"` → get WB_HI, WB_LMI, etc. codes |
| 2 | `who_query_indicator_data` | Filter by `income_group_codes` (passes `SpatialDimType eq 'WORLDBANKINCOMEGROUP'` + `SpatialDim in (...)`) |

### `who_query_indicator_data` — upstream call breakdown

| # | Call | Purpose |
|:--|:-----|:--------|
| 1 | `GET /DIMENSION/COUNTRY/DimensionValues` | Resolve country labels when present. Code-only queries skip this step. |
| 2 | `GET /{indicatorCode}?$filter=...&$select=...&$orderby=...&$top=...&$skip=...&$count=true` | Filter, order and page observations. |
| 3 | `GET /{indicatorCode}?$top=0&$count=true` | On a filtered zero, check whether the indicator itself is empty. Reuse an unfiltered count when available. |

The observation request combines filters in OData so totals and offsets refer to the same selection. Use `COUNTRY` with `SpatialDim in ('JPN','USA')` for specific countries or `WORLDBANKINCOMEGROUP` with `SpatialDim in ('WB_HI')` for an income group. Other geography types use `spatial_type`. Omitting spatial filters includes all geographies.

---

## Tool Schemas (detail)

### `who_search_indicators`

```
input:
  query: string — words matched independently in decoded, NFKC-normalized indicator names, with exact-code fallback
  limit: number (default 20, max 1000) — max results to return
  offset: number (default 0)
output:
  indicators: Array<{ indicatorCode: string, indicatorName: string }>
  totalCount: number — total count matching the selected name-search or exact-code result set
  hasMore: boolean
  nextOffset: number? — continuation offset
  notice: string? — limit, pagination, or past-end guidance
errors:
  - no_results: NotFound — when query matches nothing
annotations: readOnlyHint: true, openWorldHint: false
```

**Implementation note:** Loads `GET /Indicator?$count=true&$orderby=IndicatorCode` (without `$top`) into an instance-scoped 1-hour in-memory cache of HTML-decoded, NFKC-normalized, lowercased indicator names. This avoids WHO's 20-word OData filter limit and matches displayed Unicode symbols such as `²` and `≥` while excluding raw entity digits. Concurrent cold searches share a refcounted in-flight load: cancelling one caller rejects it as `RequestCancelled` without aborting other waiters, cancelling the sole waiter aborts the upstream request, and each waiter enforces its own `GHO_REQUEST_TIMEOUT_MS` deadline. Both search and `who_list_indicators` require a valid non-negative integer `@odata.count`; full-catalog loads also reject `@odata.nextLink != null`, `value.length !== @odata.count`, or malformed entries as non-retryable `ServiceUnavailable` without caching. Queries that are blank after HTML decoding (such as `&#32;` or `&#160;`) fail `ValidationError` before touching the cache or network. Name matching requires every unique whitespace-separated token as a substring (no accent folding, stemming, or fuzzy expansion); on zero name matches, falls back to a case-insensitive exact `query.trim()` match on `IndicatorCode`. Tool descriptions and server instructions note that listed catalog rows can hold no observations and direct callers to confirm availability with `who_get_indicator_metadata` (up to 10 codes per call) before calling `who_query_indicator_data`.

### `who_list_indicators`

```
input:
  limit: number (default 50, max 1000)
  offset: number (default 0)
output:
  indicators: Array<{ indicatorCode: string, indicatorName: string }>
  totalCount: number
  offset: number — offset this page started at
  hasMore: boolean
  pageInfo: string — "offset {offset}, showing {returned} of {totalCount}"
  nextOffset: number? — continuation offset, present only when hasMore
  notice: string? — limit clamp, paging, or past-end guidance
annotations: readOnlyHint: true, openWorldHint: false
```

Queries `/Indicator` upstream with `$count=true` (requiring a valid non-negative integer `@odata.count`) rather than the in-memory search cache. Its description warns that listed catalog rows can hold no observations and directs callers to confirm candidate availability with `who_get_indicator_metadata` (up to 10 codes per call) before querying.

### `who_get_indicator_metadata`

```
input:
  indicator_codes: string[] — up to 1,000 entries, first 10 processed; max 10 when clamping disabled
output:
  indicators: Array<{
    indicatorCode: string,
    indicatorName: string,
    availability: "available" | "empty" | "unknown",
    dimensionsNote: string?,
    dimensions: Array<{ dimension: string, dimensionName: string }>
    — dimension maps to IndicatorDimension.Dimension (e.g. "COUNTRY", "SEX")
    — dimensionName maps to IndicatorDimension.DimensionName (e.g. "Country", "Sex")
  }>
  notFound: string[] — processed codes resolving to neither a catalog entry nor dimension rows
  unprocessedCodes: string[]? — remaining request entries, in order, to submit next
errors:
  - all_not_found: NotFound — no processed code resolves and no continuation remains
annotations: readOnlyHint: true, openWorldHint: false
```

Catalog identity and dimension metadata are resolved separately. A catalog match supplies the canonical code and name, including when requested with different casing. A code with dimension rows alone retains its code as the fallback name. Only a code with neither signal enters `notFound`; an empty dimension listing on a valid code carries `dimensionsNote`. `PUBLISHSTATE` is excluded because it is not a caller-filterable data dimension.

Observation counts are independent of the dimension table. Check each distinct resolved catalog code once per processed batch, even when dimensions are listed. A positive unfiltered count establishes `available` and an explicit zero establishes `empty`. Missing counts, failed checks and dimension-only identities leave availability `unknown`. The metadata resource uses the same check.

### `who_query_indicator_data`

```
input:
  indicator_code: string — e.g. "WHOSIS_000001"
  country_codes: string[]? — WHO codes including historical codes, or exact COUNTRY labels, e.g. ["JPN","Kenya"]
  region_codes: string[]? — WHO region codes e.g. ["AFR","EUR"]
  income_group_codes: string[]? — World Bank codes e.g. ["WB_HI","WB_LMI"]
  spatial_type: string? — any SpatialDimType rows carry, e.g. "GLOBAL", "WORLDBANKREGION"; alone returns every row of that type
  spatial_codes: string[]? — narrows spatial_type to specific codes; requires spatial_type
  year_from: number? — start year inclusive
  year_to: number? — end year inclusive
  sex: enum? — "SEX_BTSX" | "SEX_FMLE" | "SEX_MLE"
  dim1_value: string? — full prefixed Dim1 code (e.g. "AGEGROUP_YEARS05-14"); sex takes precedence with a notice
  dim2_value: string? — full prefixed code in the observed second dimension position
  dim3_value: string? — full prefixed code in the observed third dimension position
  data_source: string? — full DataSourceDim code (e.g. "DATASOURCE_NLIS_312831"); composes with any spatial filter
  include_uncertainty: boolean (default true) — whether to include Low/High bounds in output
  limit: number (default 25, max 1000)
  offset: number (default 0) — a zero-based offset at or beyond a positive totalRows returns an empty page
  sort: enum (default "year_desc") — "year_desc" | "year_asc" | "value_desc" | "value_asc"
output:
  rows: Array<{
    indicatorCode: string,
    spatialDimType: string?,
    spatialDim: string?,          -- resolve codes to labels via who_list_dimension_values (dimension=spatialDimType, codes)
    parentLocation: string?,      -- ParentLocation: parent WHO region name, absent on region/aggregate rows
    parentLocationCode: string?,  -- ParentLocationCode: parent WHO region code, chainable to region_codes
    year: number?,
    period: string?,
    dim1Type: string?,
    dim1: string?,                -- resolve codes via who_list_dimension_values (dimension=dim1Type, codes)
    dim2Type: string?,            -- Dim2 type when present (e.g. AGEGROUP, ENVCAUSE)
    dim2: string?,                -- Dim2 value when present; resolve via who_list_dimension_values (dimension=dim2Type, codes)
    dim3Type: string?,            -- Third dimension type when present
    dim3: string?,                -- Third dimension value when present; resolve via who_list_dimension_values (dimension=dim3Type, codes)
    dataSourceDimType: string?,   -- "DATASOURCE" when the indicator records the source
    dataSourceDim: string?,       -- Data-source code; resolve via who_list_dimension_values (dimension="DATASOURCE", codes)
    numericValue: number?,
    low: number?,
    high: number?,
    displayValue: string?,
    comments: string?
  }>
  appliedFilters: { indicatorCode, spatialFilter?, yearRange?, sex?, dim1Value?, dim2Value?, dim3Value?, dataSource?, ordering }
  totalRows: number?  -- present for a consistent OData count
  totalCount: number?  -- alias of totalRows
  truncated: boolean?  -- true when rows remain after this page
  offset: number  -- offset this page started at
  hasMore: boolean?
  pageInfo: string  -- page position, with an unknown total called out explicitly
  nextOffset: number?  -- continuation offset
  notice: string?  -- composed filter, limit, and pagination guidance
errors:
  - indicator_not_found: NotFound — 404 on /{indicatorCode} within the WHO query length limit
  - query_too_long: ValidationError — 404 with a query string over 2,048 bytes
  - indicator_empty: NotFound — an unfiltered count confirmed zero published observations; recovery routes to who_search_indicators and who_get_indicator_metadata (up to 10 candidate codes per call)
  - unresolved_country: ValidationError — no supplied label resolved to a unique WHO country
  - country_lookup_unavailable: ServiceUnavailable — the COUNTRY lookup was incomplete and no direct codes were supplied
  - no_data: NotFound — no rows for this selection and no confirmed global zero
  - ambiguous_spatial_filter: ValidationError — when more than one of country_codes, region_codes, income_group_codes, spatial_type are provided (SpatialDimType can only be one per request)
  - spatial_codes_without_type: ValidationError — spatial_codes provided without spatial_type
  - invalid_year_range: ValidationError — year_from is greater than year_to
  - invalid_query: ValidationError — the GHO API rejected the generated OData query (a filter value is not a valid literal)
  - malformed_identifier: ValidationError — indicator_code carries an unpaired UTF-16 surrogate
annotations: readOnlyHint: true, openWorldHint: false
```

**Long queries.** WHO returns 404 for queries over 2,048 bytes even on valid indicators. Use literal commas to shorten long queries, then omit `$select` only if needed. This preserves the filters, order and page in one request. Still send larger queries because mirrors may accept them.

**Geography.** Each observation has one `SpatialDimType`. Reject multiple spatial selectors. The country, region and income-group selectors pair a fixed type with a `SpatialDim in (...)` predicate. `spatial_type` accepts other published types. WHO accepts codes across types, but the tool requires `spatial_type` with `spatial_codes` so the codes refer to one geography type. Queries without a spatial filter can mix types.

`country_codes` accepts WHO codes and unique COUNTRY labels. Reject two-letter ASCII codes before contacting WHO, even in mixed lists. Compare trimmed labels case-insensitively, preserving accents and punctuation. Use resolved codes in filters and coverage checks. Only a complete first page can establish that a requested code has no matching rows. If a label is ambiguous or the vocabulary cannot be read completely, keep usable entries and disclose skipped labels. The lookup shares the observation deadline.

**Period overlap.** Apply `year(TimeDimensionEnd) ge year_from` and `year(TimeDimensionBegin) le year_to` independently for the supplied bounds. Each predicate falls back to `TimeDim` only when its own boundary is null. Group the alternatives before combining filters. A 2012–2014 search therefore includes 2010–2017 observations even when `year` is 2017.

**Ranking.** Year sorts order by `TimeDim`, then `SpatialDim`, `Dim1` and `Id`. Value sorts require `NumericValue ne null` before counting or paging, then order by `NumericValue`, `SpatialDim` and `Id`. Zero remains eligible. `Id` breaks ties across pages. Ranking applies to individual observations, so constrain the period, geography type, strata and source for comparable results.

**Incomplete counts.** When a nonempty page has no reliable count, return the observations with an unknown total in `pageInfo` and suggest a continuation offset in `notice`. Omit `totalRows`, `totalCount`, `hasMore`, `truncated` and `nextOffset`. Without a reliable total the server cannot establish complete coverage.

**Cross-cutting filters:** `sex` adds `Dim1Type eq 'SEX' and Dim1 eq '{sex}'` and takes precedence over `dim1_value`. Positional values add escaped equality predicates on Dim1, Dim2, or Dim3, and `data_source` adds `DataSourceDim eq '{code}'` after them. Discover positions from observation type/value pairs: metadata alone does not identify a slot. Empty values are ignored with a notice, and applied-filter echoes include only predicates actually used.

### `who_list_dimension_values`

```
input:
  dimension: string — dimension code, e.g. "COUNTRY", "REGION", "SEX", "WORLDBANKINCOMEGROUP", "AGEGROUP"
  codes: string[]? — 1–1,000 nonblank exact value codes (first 25 processed; max 25 when clamping disabled); case-insensitive, composes with parent_code
  parent_code: string? — restrict values to this parent
  limit: number (default 100, max 1000)
  offset: number (default 0)
output:
  dimension: string
  unprocessedCodes: string[]? — remaining codes entries beyond the 25-entry batch cap, in request order
  values: Array<{
    code: string,             — maps to DimensionValue.Code (raw)
    label: string,            — maps to DimensionValue.Title (HTML entities decoded once)
    parentCode?: string,      — maps to DimensionValue.ParentCode (raw, e.g. WHO region code for a country)
    parentLabel?: string,     — maps to DimensionValue.ParentTitle (HTML entities decoded once)
    parentDimension?: string  — maps to DimensionValue.ParentDimension (raw, e.g. "REGION" for country entries)
  }>
  totalCount: number
  hasMore: boolean
  nextOffset: number?
  notice: string?
errors:
  - dimension_not_found: NotFound — the dimension returned no values and GET /DIMENSION/{code} returned HTTP 404
  - malformed_identifier: ValidationError — dimension carries an unpaired UTF-16 surrogate
  - query_too_long: ValidationError — a query over 2,048 bytes returned HTTP 404
annotations: readOnlyHint: true, openWorldHint: false
```

**Implementation note:** The values endpoint returns HTTP 200 with an empty array for unknown dimensions, existing empty dimensions (such as `COUNTY`), and unmatched filters. `listDimensionValues` requires a valid non-negative integer `@odata.count` (failing with `ServiceUnavailable` if missing or invalid). Whenever `total === 0` — unfiltered or filtered — it probes `GET /DIMENSION/{code}`: HTTP 404 throws `dimension_not_found` with `who_list_dimensions` recovery guidance (surfaced by the tool and all three `who://dimension` resources), any other metadata failure propagates, and HTTP 200 returns an empty page with a notice distinguishing an existing empty dimension from an unmatched filter. `Title` and `ParentTitle` decode HTML entities once via `decodeIndicatorName` before Markdown escaping, while codes remain raw.

When `codes` is supplied, `applyReadLimit` bounds the processed batch to 25 entries and returns remaining entries in `unprocessedCodes` (repaired via `wellFormed()`). Simple codes emit `Code in (...)` while codes containing `'` or `\` emit `Code eq '...'` clauses joined with `or` (WHO's OData parser rejects doubled apostrophes and unescaped backslashes inside `in (...)`), parenthesized when combined with `ParentCode eq '...'` via `and`. Queries exceeding 2,048 bytes compact `%2C` to `,` before sending and map a resulting HTTP 404 to `query_too_long`. On a single-page result (`offset === 0 && !hasMore`), unmatched processed codes (case-insensitive) are named in `notice`. Values use deterministic `Code` ordering; an offset past a nonempty selection returns an empty page. On the three `who://dimension/{dimensionCode}/values` resources, any page with `hasMore` emits the complete next continuation URI (`?limit={limit}&offset={nextOffset}`, plus `&parentCode={parentCode}` when filtered) in `notice`.

### `who_list_dimensions`

```
input:
  (none)
output:
  dimensions: Array<{ code: string, title: string }>
    — maps to GET /DIMENSION response: Code → code, Title → title
errors:
  (none expected — stable catalog endpoint)
annotations: readOnlyHint: true, openWorldHint: false
```

Returns the full list of dimension type codes and human-readable titles (e.g. `{ code: "AGEGROUP", title: "Age Group" }`). Use when callers need to discover what dimension codes exist before calling `who_list_dimension_values`. There are many dimension types beyond the common ones — this endpoint exposes all of them.

---

## API Reference

### Base URL

```
https://ghoapi.azureedge.net/api/
```

### Key endpoints

| Endpoint | Purpose |
|:---------|:--------|
| `GET /Indicator` | Indicator catalog |
| `GET /DIMENSION` | All dimension type codes and titles |
| `GET /DIMENSION/{code}/DimensionValues` | Valid values for one dimension type |
| `GET /IndicatorDimension` | Cross-reference: which dimensions an indicator uses |
| `GET /{IndicatorCode}` | Data rows for one indicator |

### OData query parameters

| Parameter | Supported | Notes |
|:----------|:----------|:------|
| `$filter` | Yes | `eq`, `ne`, `in()`, `contains()`, `and`, `or`, `ge`, `le`, `gt`, `lt` |
| `$select` | Yes | Reduces payload significantly for large result sets |
| `$orderby` | Yes | e.g. `NumericValue desc` |
| `$top` | Yes | Page size cap |
| `$skip` | Yes | Offset-based paging |
| `$count=true` | Yes | Returns `@odata.count` in response alongside `value` |
| `$format=json` | Not needed | Responses are JSON by default |

### Spatial dimension types in data

| SpatialDimType | Example values | When to use |
|:---------------|:---------------|:------------|
| `COUNTRY` | `JPN`, `USA`, `BRA`, historical WHO codes | Country-level data |
| `REGION` | `AFR`, `AMR`, `EMR`, `EUR`, `SEAR`, `WPR` | WHO regional aggregates |
| `WORLDBANKINCOMEGROUP` | `WB_HI`, `WB_LMI`, `WB_LI`, `WB_UMI`, `WB_MI` | Income-group aggregates |
| `GLOBAL` | `GLOBAL` | Global aggregate; `spatial_type` |
| `UNREGION` | Numeric strings like `"30"`, `"513"` | UN regional aggregates; `spatial_type` |
| `UNSDGREGION` | e.g. `"UNSDG_SUBSAHARANAFRICA"` | UN SDG regional aggregates; `spatial_type` |
| `WORLDBANKREGION` | e.g. `WB_SSA` | World Bank regional aggregates; `spatial_type` |
| `GBDREGION` | e.g. `GBD_IHME_ASIACEN` | Global Burden of Disease regional aggregates; `spatial_type` |
| `UNICEFREGION` | e.g. `UNICEFREGIONESA` | UNICEF regional aggregates; `spatial_type` |
| `MGHEREG` | e.g. `MDG_CCA`, `MDG_DEV` | MGHE regional aggregates; `spatial_type` |

### Error behavior

- `GET /{UnknownIndicatorCode}` → HTTP 404, empty body
- `GET /{IndicatorCode}?$filter=SpatialDim eq 'INVALID'` → HTTP 200, `{ "value": [] }`
- `GET /DIMENSION/UNKNOWNCODE/DimensionValues` → HTTP 200, `{ "value": [] }` (not a 404)
- `GET /IndicatorDimension?$filter=IndicatorCode eq 'UNKNOWNCODE'` → HTTP 200, `{ "value": [] }` (not a 404)
- `$skip` beyond end of indicator list → HTTP 200, `{ "value": [] }`

---

## Design Decisions

**1. No convenience "query by name" shortcut tool.** The initial idea was a `who_get_indicator` that accepts a plain English description and finds-then-fetches in one call. Deferred: without semantic search the name matching would be brittle (substring word matching on indicator names), and the two-step workflow (`who_search_indicators` → `who_query_indicator_data`) is only marginally longer while giving the agent explicit confirmation of which indicator code it's using. Add a shortcut if user feedback shows friction.

**2. Six tools, not three.** Could collapse list/search/metadata into a single tool with a `mode` enum. Kept them separate because the operations have distinct preconditions, input shapes, and output schemas — collapsing would force awkward optional output fields and a longer description. `who_list_dimensions` is a trivial GET on `/DIMENSION` that returns available dimension type codes; without it, callers must already know valid dimension codes to pass to `who_list_dimension_values`, making dimension discovery a dead end.

**3. Spatial filter is mutually exclusive per call.** OData data rows are stamped with exactly one `SpatialDimType`. A query mixing `COUNTRY` and `WORLDBANKINCOMEGROUP` would require two requests. The tool errors explicitly rather than silently splitting into two calls — agents should know what they're getting, not receive silently merged results from two query paths. `spatial_type` (with optional `spatial_codes`) is a fourth member of the same exclusive set: one geography type per call, with codes always paired to a type.

**4. No DataCanvas.** Considered for cross-indicator SQL queries. Deferred: the primary workflows are single-indicator filtered queries, not cross-indicator joins. Adding DuckDB as a dependency for a read-only research server feels disproportionate. Revisit if multi-indicator comparison becomes a core use case.

**5. Resources are supplementary.** `who://indicator/{code}/metadata` and `who://dimension/{code}/values` cover the same data as two of the tools. Kept them because the data is stable (indicator metadata rarely changes), addressable by URI, and useful as injectable context. Tool coverage is primary.

**6. Filters do not require a metadata lookup.** The sex filter adds a Dim1 SEX predicate; positional filters select their corresponding values. A wrong position can yield no data, so callers inspect observation type/value pairs when they do not already know the layout. Metadata lists types without positions and may be absent for valid indicators.

**7. Three positional filters share the query path.** Age and cause dimensions can occur beyond Dim1, so `dim2_value` and `dim3_value` select discovered coordinates without fetching and discarding other strata client-side. Returned type/value pairs retain all three positions independently, including sparse rows.

**8. PUBLISHSTATE filtered from metadata output.** The `/IndicatorDimension` endpoint returns `PUBLISHSTATE` as a dimension for many indicators. This is an internal publishing workflow dimension, not a data dimension callers can filter on in `who_query_indicator_data`. Strip it from `who_get_indicator_metadata` output to avoid confusing callers.

---

## Known Limitations

- **No indicator theme/category navigation.** The `DIMENSION/GHO/DimensionValues` endpoint supplies a flat list with `Code` and `Title` fields rather than a theme hierarchy. Use indicator search or catalog browsing for discovery.
- **Indicator codes are opaque.** Codes like `WHOSIS_000001` or `NCD_CCS_DiabetesTest` don't self-describe their domain. Agents must search by name.
- **Cross-spatial queries require multiple calls.** Comparing a specific country to its WHO region aggregate requires two separate `who_query_indicator_data` calls.
- **No dedicated subnational filter.** Spatial filter parameters select country, WHO region, or World Bank income-group codes; the tools do not expose a dedicated subnational selector.
- **Data currency varies by indicator.** Use the published `period` where present. A reference year alone cannot establish survey dates. The tools omit the record timestamp (`Date`), so they cannot establish when WHO last updated a row.
- **Empty body on 404.** When `GET /{IndicatorCode}` returns 404, the response body is empty. The service layer must detect the HTTP status rather than trying to parse a structured error.

---

## Decisions Log

| Date | Decision | Rationale |
|:-----|:---------|:----------|
| 2026-05-23 | Six tools: search, list, metadata, query data, list dimension values, list dimensions | Goal-first: the primary workflows are discover → confirm dimensions → query. Added who_list_dimensions because who_list_dimension_values requires knowing valid dimension codes — without a discovery path, dimension browsing is a dead end. |
| 2026-05-23 | Spatial filter is mutually exclusive (COUNTRY vs REGION vs WORLDBANKINCOMEGROUP) | The OData data model stamps each row with one SpatialDimType. Silently splitting into two calls and merging would produce surprising output. Explicit error with guidance is safer. |
| 2026-05-23 | No DataCanvas | Single-indicator filtered queries are the 95% case. Multi-indicator SQL joins are a future need, not a current one. |
| 2026-05-23 | No semantic/convenience "query by natural language name" shortcut | `contains()` keyword matching is already exposed via `who_search_indicators`. An opaque shortcut that hides indicator code selection removes agent visibility into which indicator is being queried — bad for research workflows that need citation precision. |
| 2026-05-23 | No auth config | GHO API is public, no API key required. No `server-config.ts` fields needed beyond base URL override and request timeout. |
| 2026-05-23 | Resources added for indicator metadata and dimension values | Both are stable, URI-addressable, and useful as injectable context. Tools are primary; resources are convenience for clients that support them. |
