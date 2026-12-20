---
name: who-gho-guide
description: Use with who_* tools to rank WHO GHO observations, compare countries or aggregates over a common period, discover age/sex/cause dimension positions, and distinguish missing metadata or incomplete pages from missing data.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.2"
---

## Scope

Use WHO GHO for country and aggregate health statistics, including life expectancy, disease, mortality, immunization, and health-system indicators. The upstream API is public and needs no key. These tools return catalog names, dimension catalogs, and observations; they do not provide clinical advice or complete indicator methodology. The tools do not expose WHO’s update timestamp.

## Identifiers

| Identifier | Source |
|:---|:---|
| Indicator code | `who_search_indicators` or `who_list_indicators`; use the returned canonical spelling, not a code inferred from a name |
| Dimension type | `who_list_dimensions`, indicator metadata, or an observation's dimension type |
| Dimension value | `who_list_dimension_values` for that type; pass `codes` (up to 25 per call, submitting any returned `unprocessedCodes` next) to resolve observation codes without scanning a whole dimension |
| Country or aggregate code | Look up COUNTRY, REGION or WORLDBANKINCOMEGROUP values. COUNTRY includes historical codes such as `SDN736`. Use `JPN` for Japan. A two-letter code like `JP` rejects the whole country list. Exact WHO country labels also work if unique. Preserve punctuation and accents. |
| Other aggregate geography (world, other regional groupings) | A `spatialDimType` value seen on returned rows, such as `GLOBAL`; `spatial_type` reaches those rows, optionally narrowed with `spatial_codes` |
| Dimension value filter | The full prefixed code as returned on rows or in the catalog (`AGEGROUP_YEARS05-14`, not `YEARS05-14`) |

`parentLocation` and `parentLocationCode` describe the row's parent WHO region, not the name and code of the row's own geography. Resolve the row's `spatialDim` using its `spatialDimType` catalog.

## Gates

- Compare the same indicator, geography type, period, sex and age or cause group. Keep the full indicator name and published periods in the answer. An observation for `2010-2017` can match a 2012–2014 filter and carry `year: 2017`. Report the full period. Neither the year nor the overlap establishes when a survey ran.
- Rows that share country, year, and dimensions but differ in `dataSourceDim` are estimates from different sources, not duplicates. Compare within one source, or select one with `data_source`.
- Before applying an age or cause filter, inspect returned dimension type/value pairs. Metadata lists dimension types without assigning positions. Match a discovered value to its observed position; the same kind of dimension need not occupy the same slot across indicators.
- Listed catalog rows can hold no observations. Confirm candidate codes with one `who_get_indicator_metadata` call (up to 10 codes per call) before calling `who_query_indicator_data`, and read `availability` independently of the dimension list. For `empty` or a query failure with `indicator_empty`, search for candidate measures with `who_search_indicators` and batch-check their availability with `who_get_indicator_metadata`. For `unknown`, or when an available indicator lacks a dimension listing, inspect a small sample if possible. A sample establishes only the coordinates present on those rows.
- Before an exhaustive ranking or an absence claim, follow pagination for the relevant selection and check coverage of every requested country or aggregate. A newest-first page across several countries does not establish the latest available observation for each one. Check for skipped country labels and resolve them through `who_list_dimension_values` before claiming full coverage.
- On `no_data` with a value sort, try year order to include observations without a numeric value. Check code provenance and dimension positions, then broaden one filter at a time. A failed count or an upstream outage cannot establish absence.
- Read notices and applied filters before interpreting results. An ignored empty filter does not restrict the query. Submit any `unprocessedCodes` returned by `who_get_indicator_metadata` or `who_list_dimension_values` in subsequent calls; they have not been checked and do not belong in `notFound` or unmatched codes.
- Preserve missing numeric values, years, dimensions, and uncertainty bounds as missing. Do not replace them with zero or infer a missing bound from the other bound.

## Workflows

### Compare countries or build a country profile

Resolve the intended measure by name, check its full catalog name, and confirm availability with `who_get_indicator_metadata` before querying. For multiple indicators, resolve each independently; similar names need not denote the same population or measure. Fetch matching country and dimension strata, using one data source where rows carry `dataSourceDim`, then choose a common observation period for a direct comparison. Check the actual labels even when the year filters match. If the task instead calls for each country's latest data, establish coverage separately for each country and label differing periods. Follow pages until the selected comparison is complete, or explicitly report the uncovered countries or strata.

### Rank observations

For a country ranking, select the COUNTRY geography and a common period and population. Use one source where possible. Sort by value and check the returned coordinates before treating the top rows as different countries. A country can appear several times. Check for ties across the page boundary and use year order to investigate missing numeric observations.

### Compare countries with a WHO regional aggregate

Resolve the region through `who_list_dimension_values`. To obtain its constituent countries, use the COUNTRY catalog's parent hierarchy and collect every page of matching country codes. Query those countries through `who_query_indicator_data`; query the region's own aggregate in a separate call. Keep country and aggregate rows distinct when presenting them. Use WHO's aggregate observation rather than substituting an average of country values. For the world aggregate or another regional grouping, query by `spatial_type` (for example `GLOBAL`) instead of a region code.

### Explore age and cause breakdowns

Inspect indicator metadata, then obtain rows for a narrow geography and time range without speculative cross-cutting filters. Read every supplied dimension type/value pair and resolve labels in that type's catalog. For example, `MORT_100` can carry SEX in the first position, AGEGROUP in the second, and CHILDCAUSE in the third. Use the observed positions to select the age/cause strata, then check the returned coordinates against the intended selection. Retain cause and age coordinates, and `dataSourceDim` when present, when comparing rows that otherwise share country, year, and sex.

If metadata is missing, use the same row-discovery route. If a supplied type or value is absent from a sparse row, do not infer it from another row. The tool schemas own the available positional filters and their precedence.
