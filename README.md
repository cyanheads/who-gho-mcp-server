<div align="center">
  <h1>@cyanheads/who-gho-mcp-server</h1>
  <p><b>Query WHO Global Health Observatory data — over 3,000 indicators across 194 member states with country, region, year, and sex filters via MCP. STDIO or Streamable HTTP.</b>
  <div>6 Tools • 4 Data Resources • 1 Skill</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.5.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/who-gho-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/who-gho-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/who-gho-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/who-gho-mcp-server/releases/latest/download/who-gho-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22who-gho-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fwho-gho-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

**Public Hosted Server:** [https://who-gho.caseyjhand.com/mcp](https://who-gho.caseyjhand.com/mcp)

</div>

---

## Overview

Search over 3,000 indicators from the WHO Global Health Observatory. Check whether WHO publishes observations for an indicator, compare countries or regions over a common period, and rank numeric observations.

### Tools

| Tool | Description |
|:---|:---|
| `who_search_indicators` | Search the GHO indicator catalog by keyword in indicator names |
| `who_list_indicators` | Browse the full indicator catalog with pagination |
| `who_get_indicator_metadata` | Fetch indicator names, data availability and dimension types, processing 10 codes per call with continuation for larger batches |
| `who_list_dimensions` | List all dimension type codes available in the GHO API |
| `who_list_dimension_values` | List valid codes and labels for a dimension type (COUNTRY, REGION, SEX, etc.) or resolve specific codes |
| `who_query_indicator_data` | Filter one indicator by geography, period, source and dimensions, then sort by year or numeric value |

### Resources

| Resource | Description |
|:---|:---|
| `who://indicator/{indicatorCode}/metadata` | Name, data availability and supported filter dimensions for a single indicator |
| `who://dimension/{dimensionCode}/values` | First 100 values for a dimension type |
| `who://dimension/{dimensionCode}/values{?limit,offset}` | One explicit page of a dimension type's values |
| `who://dimension/{dimensionCode}/values{?limit,offset,parentCode}` | One explicit page, narrowed to a parent code |

Each mirrors data also reachable via `who_get_indicator_metadata` and `who_list_dimension_values` — useful for clients that inject resources as context but don't call tools.

### Agent skill

[who-gho-guide](./skills/who-gho-guide/SKILL.md) covers dimension-position discovery, complete country comparisons, and countries versus regional aggregates. It ships with plugin installs, npm, Docker, and the MCPB bundle. MCP clients can discover its `SKILL.md` through `resources/list` or the `io.modelcontextprotocol/skills` extension (`skills/list`, `skills/get`, and `resources/directory/read`); the server also exposes the `skill://{+path}` resource template.

## Capability reference

### `who_search_indicators` <sub>tool</sub>

- Searches in memory over the HTML-decoded, NFKC-normalized indicator catalog cached for 1 hour — removes the 20-word upstream OData filter limit and matches displayed Unicode symbols such as `²` and `≥` case-insensitively (`who_list_indicators` and metadata lookups continue to query WHO upstream)
- Each whitespace-separated word must match a substring in the indicator name, in any order; no stemming, accent folding, or fuzzy expansion. If names have no matches, a case-insensitive exact indicator-code lookup is attempted.
- Listed catalog rows can hold no observations — confirm candidate availability and dimension types with `who_get_indicator_metadata` (up to 10 codes per call) before calling `who_query_indicator_data`
- Offset-based pagination (`offset`, default 0) with `limit` default 20, max 1,000. Reports `totalCount`, `hasMore`, `pageInfo`, `nextOffset`
- An offset at or beyond `totalCount` returns an empty page; a `no_results` error is raised only when nothing matches at all

---

### `who_list_indicators` <sub>tool</sub>

- No keyword required — browse the full indicator catalog
- Listed catalog rows can hold no observations — confirm candidate availability and dimension types with `who_get_indicator_metadata` (up to 10 codes per call) before calling `who_query_indicator_data`
- Offset-based pagination via `limit` (default 50, max 1,000) and `offset`
- Returns `totalCount`, `hasMore`, `pageInfo`, `offset`, and `nextOffset` (when more remain), plus a `notice` when more remain, the limit was clamped, or the offset is past the end
- An offset at or beyond `totalCount` returns an empty page with a notice naming the last reachable offset

---

### `who_get_indicator_metadata` <sub>tool</sub>

- Accepts up to 1,000 indicator codes and processes the first 10 in parallel; submit returned `unprocessedCodes` next. With `GHO_CLAMP_LIMITS=false`, batches over 10 are rejected.
- Returns the full indicator name and supported dimension types (e.g. `COUNTRY`, `SEX`, `REGION`, `AGEGROUP`) for each resolved code
- `availability` reports `available`, `empty` or `unknown` from the unfiltered observation count. A failed check leaves the metadata intact.
- When `dimensions` is empty, read `dimensionsNote`. A valid indicator can have observations without a dimension listing. Inspect a sample row to determine dimension positions.
- Codes resolving to neither a catalog entry nor dimension rows land in `notFound`; the call fails when no processed code resolves and no unprocessed codes remain

---

### `who_list_dimensions` <sub>tool</sub>

- No inputs — returns every dimension type code and human-readable title in the GHO catalog
- Common types: `COUNTRY`, `REGION`, `SEX`, `WORLDBANKINCOMEGROUP`, `AGEGROUP`
- Use to discover codes before calling `who_list_dimension_values`

---

### `who_list_dimension_values` <sub>tool</sub>

- Returns codes and labels for the dimension's values (e.g. the 234 country entries, the 43 WHO region codes), plus optional parent-hierarchy fields (`parentCode`, `parentLabel`, `parentDimension`). Labels (`label`, `parentLabel`) decode HTML entities to match indicator catalog names while codes remain raw.
- `codes` resolves specific dimension value codes case-insensitively and returns canonical WHO spellings in `Code` order, composing with `parent_code`. Accepts up to 1,000 entries and processes the first 25 per call, returning the rest in `unprocessedCodes` to submit next. With `GHO_CLAMP_LIMITS=false`, batches over 25 are rejected. On a single-page result (`offset` 0 and `!hasMore`), unmatched processed codes are named in `notice`. Queries exceeding WHO's 2,048-byte limit that return HTTP 404 fail with `query_too_long`.
- `parent_code` narrows hierarchical dimensions — `dimension: "COUNTRY"` with `parent_code: "EUR"` returns the 58 countries in the WHO European Region
- Values are ordered by `Code`. Use `offset` and `limit` (default 100, max 1,000) to page through large dimensions such as `DATASOURCE` and `DHSMICSGEOREGION`.
- Whenever `totalCount` is 0, the server checks dimension metadata — existing empty dimensions (such as `COUNTY`) and unmatched `parent_code` or `codes` filters return an empty page with a notice, while HTTP 404 returns `dimension_not_found`
- An unpaired UTF-16 surrogate in `dimension` fails as a typed `malformed_identifier` validation error

---

### `who_query_indicator_data` <sub>tool</sub>

- Spatial filters are mutually exclusive per call: `country_codes` (WHO codes or exact country labels), `region_codes` (WHO aggregate rows), `income_group_codes` (World Bank aggregate rows), or `spatial_type` (any geography type rows carry in `spatialDimType`, e.g. `GLOBAL`, `WORLDBANKREGION`, `GBDREGION`; optionally narrowed with `spatial_codes`, which requires `spatial_type`) — supplying more than one is a validation error
- In `country_codes`, use `JPN` for Japan. Two-letter codes such as `JP` reject the whole request, even alongside a valid code. Historical codes such as `ME1` and `SDN736` work. Labels must match one COUNTRY entry after trimming and ignoring case. Preserve punctuation and accents. When a label is ambiguous, missing or unavailable, a mixed request keeps usable entries and reports skipped labels. Check all pages before concluding a country has no rows.
- `data_source` selects one source on indicators that publish estimates from several surveys for the same country, year, and sex; rows carry `dataSourceDimType` / `dataSourceDim` (full code, e.g. `DATASOURCE_NLIS_312831`, from `who_list_dimension_values` with `dimension="DATASOURCE"`). Composes with any spatial filter
- `year_from` and `year_to` select overlapping periods, including the endpoints. A 2012–2014 query can return `period: "2010-2017"` with `year: 2017`. `year` retains WHO’s reference year. `period` appears when WHO supplies a distinct label.
- `sex` (`SEX_BTSX`, `SEX_FMLE`, `SEX_MLE`) applies only when SEX occupies the first dimension slot. It overrides `dim1_value` with a notice. For `dim1_value`, `dim2_value` and `dim3_value`, inspect the positions on a returned row and use full codes such as `AGEGROUP_YEARS05-14`. A bare value matches nothing.
- `include_uncertainty` defaults to true and includes `low` and `high` where available.
- `sort` defaults to `year_desc`. Both year orders (`year_desc`, `year_asc`) include rows without numbers. `value_desc` and `value_asc` rank numeric observations, including zero, before paging. For a country comparison, choose a common period, geography type, sex, age group and source where applicable.
- Pages default to 25 rows and accept up to 1,000. Read `totalRows`, `hasMore`, `pageInfo` and `nextOffset` to continue in the same order. If WHO omits the count or reports a total smaller than the returned page implies, the rows remain available. `pageInfo` reports an unknown total and the notice suggests the next offset to try.
- `indicator_empty` means WHO reports zero observations for the indicator. Listed catalog rows can hold no observations — search for candidate measures with `who_search_indicators` and confirm availability with `who_get_indicator_metadata` (up to 10 codes per call) before querying. For `no_data`, check the selected filters and sort order. A failed count check leaves overall availability unknown.
- If the tool reports `query_too_long`, retry with fewer codes or shorter filters. For all countries, use `spatial_type: "COUNTRY"` without `country_codes`.
- Typed failure reasons: `indicator_not_found`, `indicator_empty`, `no_data`, `unresolved_country`, `country_lookup_unavailable`, `ambiguous_spatial_filter`, `spatial_codes_without_type`, `invalid_year_range`, `invalid_query`, `query_too_long`, `malformed_identifier`

---

### `who://indicator/{indicatorCode}/metadata` <sub>resource</sub>

- Indicator name, supported filter dimensions and observation `availability` as `application/json`
- `indicatorCode` comes from `who_search_indicators` or `who_list_indicators`
- Empty `dimensions` carries a `dimensionsNote` when the upstream dimension table lists none for the code, rather than reporting a missing indicator
- Returns a 404 error only when the code resolves to neither a catalog name nor any dimension rows

---

### `who://dimension/{dimensionCode}/values` <sub>resource</sub>

- Bare URI returns the first 100 values for the dimension (`dimensionCode` from `who_list_dimensions`), as `application/json`, with HTML entities decoded in labels while codes remain raw
- Continue to subsequent pages with `who://dimension/{dimensionCode}/values?limit={limit}&offset={nextOffset}` (adding `&parentCode={parentCode}` when filtered); paginated reads across all three dimension resources emit the complete next URI in `notice`
- Registered separately from the two paged variants below because the MCP SDK's RFC 6570 matcher treats every URI query variable as required — one template cannot serve both a bare and a paged form
- Whenever `totalCount` is 0, the server checks dimension metadata — an existing empty dimension (such as `COUNTY`) returns an empty page with a notice, while HTTP 404 returns `dimension_not_found`

---

### `who://dimension/{dimensionCode}/values{?limit,offset}` <sub>resource</sub>

- Supply both `limit` (1–1,000) and `offset`. With clamping enabled, larger limits return up to 1,000 values and a notice.
- Same page fields as the bare URI: `totalCount`, `hasMore`, `nextOffset`, and an optional `notice`
- An offset at or beyond `totalCount` returns an empty page, not an error

---

### `who://dimension/{dimensionCode}/values{?limit,offset,parentCode}` <sub>resource</sub>

- Adds `parentCode` to narrow to one parent value, e.g. `parentCode="EUR"` for countries in the WHO European Region; `limit`, `offset`, and `parentCode` must all be present in the URI
- A `parentCode` that matches nothing returns an empty page for a known dimension; unknown dimensions fail even with a parent filter
- Same output shape as the bare and paged resources: `dimension`, `values`, `totalCount`, `hasMore`, `nextOffset`, `notice`

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

WHO GHO-specific:

- Full coverage of the [WHO GHO OData API v2](https://www.who.int/data/gho/info/gho-odata-api) — indicators, dimensions, dimension values, and data queries
- Configurable base URL and service-operation deadline (`GHO_BASE_URL`, `GHO_REQUEST_TIMEOUT_MS`) for custom or mirrored deployments
- Parallel metadata fan-out for multi-code indicator lookups
- Deterministic, total row/value ordering — pagination never repeats or drops rows across pages

Agent-friendly output:

- Tool descriptions encode the cross-tool workflow — agents discover the right call order (search → metadata → query) from descriptions alone
- Structured pagination signaling (`hasMore`, `nextOffset`, `pageInfo`, and `truncated` on the data-query tool) so agents can decide whether to page further
- Discriminated, typed error reasons with a `recovery` hint on every failure path
- Distinct empty-page vs. not-found semantics — paging past the end, an unmatched filter, and a genuinely missing code each report differently instead of colliding into one generic empty result

## Getting started

### Public Hosted Instance

A public instance is available at `https://who-gho.caseyjhand.com/mcp` — no installation required. Point any MCP client at it via Streamable HTTP:

```json
{
  "mcpServers": {
    "who-gho-mcp-server": {
      "type": "streamable-http",
      "url": "https://who-gho.caseyjhand.com/mcp"
    }
  }
}
```

### Self-Hosted / Local

Add the following to your MCP client configuration file.

```json
{
  "mcpServers": {
    "who-gho-mcp-server": {
      "type": "stdio",
      "command": "bunx",
      "args": ["@cyanheads/who-gho-mcp-server@latest"],
      "env": {
        "MCP_TRANSPORT_TYPE": "stdio",
        "MCP_LOG_LEVEL": "info"
      }
    }
  }
}
```

Or with npx (no Bun required):

```json
{
  "mcpServers": {
    "who-gho-mcp-server": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@cyanheads/who-gho-mcp-server@latest"],
      "env": {
        "MCP_TRANSPORT_TYPE": "stdio",
        "MCP_LOG_LEVEL": "info"
      }
    }
  }
}
```

Or with Docker:

```json
{
  "mcpServers": {
    "who-gho-mcp-server": {
      "type": "stdio",
      "command": "docker",
      "args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/who-gho-mcp-server:latest"]
    }
  }
}
```

For Streamable HTTP, set the transport and start the server:

```sh
MCP_TRANSPORT_TYPE=http MCP_HTTP_PORT=3010 bun run start:http
# Server listens at http://localhost:3010/mcp
```

### Prerequisites

- [Bun v1.4.4](https://bun.sh/) or higher (or Node.js ≥24).
- No API key required — the WHO GHO API is public.

### Installation

1. **Clone the repository:**

```sh
git clone https://github.com/cyanheads/who-gho-mcp-server.git
```

2. **Navigate into the directory:**

```sh
cd who-gho-mcp-server
```

3. **Install dependencies:**

```sh
bun install
```

4. **Configure environment:**

```sh
cp .env.example .env
# edit .env and set optional overrides
```

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http` | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port | `3010` |
| `MCP_HTTP_ENDPOINT_PATH` | HTTP endpoint path where the MCP server is mounted | `/mcp` |
| `MCP_SESSION_MODE` | HTTP session posture: `stateless`, `stateful`, or `auto`. No tool asks the caller for input mid-handler, so the server declares `stateless`; set this only to override. | `stateless` |
| `MCP_PUBLIC_URL` | Public origin override for TLS-terminating reverse-proxy deployments | none |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth` | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.) | `info` |
| `MCP_GC_PRESSURE_INTERVAL_MS` | Opt-in Bun-only forced-GC pressure loop (ms). Try `60000` if RSS grows under sustained HTTP load. | `0` (disabled) |
| `LOGS_DIR` | Directory for log files (Node.js only) | `<project-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend: `in-memory`, `filesystem`, `supabase`, `cloudflare-kv/r2/d1` | `in-memory` |
| `GHO_BASE_URL` | WHO GHO OData API base URL (override for custom/mirrored deployments) | `https://ghoapi.azureedge.net/api/` |
| `GHO_REQUEST_TIMEOUT_MS` | Service-operation deadline in milliseconds, covering requests, body reads, retries, and backoff | `30000` |
| `GHO_CLAMP_LIMITS` | Clamp oversized positive integer page limits to 1,000 with a notice. Metadata processes 10 entries and dimension-value `codes` processes 25 entries, each returning continuation. Set `false` to advertise the maxima and reject oversized requests. | `true` |
| `OTEL_ENABLED` | Enable OpenTelemetry | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | OTLP base URL; traces and metrics export to `/v1/traces` and `/v1/metrics` under it. Log export is opt-in through `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`. | none |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log each failed tool call's arguments and result (key-name redaction only) | `false` |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker build -t who-gho-mcp-server .
docker run --rm -p 3010:3010 who-gho-mcp-server
```

The Dockerfile defaults to HTTP transport, stateless session mode, and logs to `/var/log/who-gho-mcp-server`. OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point — registers tools/resources and inits the GHO service. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`). Six tools across indicator discovery, dimension lookup, and data queries. |
| `src/mcp-server/resources` | Resource definitions. Indicator metadata and dimension values resources. |
| `src/services/gho` | WHO GHO OData API service layer — HTTP client, query builder, types. |
| `src/utils` | `wellFormed()` — repairs unpaired UTF-16 surrogates in caller-supplied strings before they reach output, enrichment, or failure data. |
| `tests/` | Unit and integration tests, mirroring the `src/` structure. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools and resources in the `createApp()` arrays
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

Apache-2.0 — see [LICENSE](./LICENSE) for details.
