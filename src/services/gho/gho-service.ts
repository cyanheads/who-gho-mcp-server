/**
 * @fileoverview GHO OData API client for the WHO Global Health Observatory.
 * @module services/gho/gho-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import {
  McpError,
  notFound,
  requestCancelled,
  serviceUnavailable,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { httpErrorFromResponse, withRetry } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import { MAX_PAGE_SIZE } from '@/utils/read-limit.js';
import { wellFormed } from '@/utils/well-formed.js';
import { decodeIndicatorName } from './decode-indicator-name.js';
import type {
  DataQueryParams,
  DataRow,
  Dimension,
  DimensionValue,
  Indicator,
  IndicatorDimensionEntry,
  IndicatorMetadata,
  ODataEnvelope,
  RawDataRow,
  RawDimension,
  RawDimensionValue,
  RawIndicator,
  RawIndicatorDimension,
} from './types.js';

/** Dimensions that are internal publishing workflow states, not user-filterable data dimensions. */
const INTERNAL_DIMENSIONS = new Set(['PUBLISHSTATE']);

/** WHO returns 404 for query strings over 2,048 bytes, even on valid indicators. */
const WHO_QUERY_LIMIT_BYTES = 2048;

/** One-hour TTL for the in-memory decoded indicator catalog cache. */
const INDICATOR_CATALOG_TTL_MS = 3_600_000;

interface CachedIndicatorEntry {
  readonly indicatorCode: string;
  readonly indicatorCodeLower: string;
  readonly indicatorName: string;
  readonly normalizedName: string;
}

interface IndicatorCatalogCache {
  readonly entries: readonly CachedIndicatorEntry[];
  readonly expiresAt: number;
}

type CatalogLoadOutcome =
  | { readonly ok: true; readonly entries: readonly CachedIndicatorEntry[] }
  | { readonly ok: false; readonly error: unknown };

interface InFlightCatalogLoad {
  readonly controller: AbortController;
  readonly promise: Promise<CatalogLoadOutcome>;
  waiters: number;
}

const normalizeSearchText = (value: string): string =>
  wellFormed(value).normalize('NFKC').toLowerCase();

type Availability = IndicatorMetadata['availability'];
const DIMENSIONS_UNAVAILABLE = {
  available:
    'WHO lists no dimensions for this indicator but publishes observations. Call who_query_indicator_data for a sample row and read dim1Type, dim2Type, and dim3Type to identify its dimensions.',
  empty:
    'WHO lists no dimensions for this indicator and reports no observations. Use who_search_indicators to find another code.',
  unknown:
    'WHO lists no dimensions for this indicator. Observation availability is unknown. If who_query_indicator_data returns a sample row, read dim1Type, dim2Type, and dim3Type to identify its dimensions.',
} satisfies Record<Availability, string>;

const observationCount = z.int().nonnegative();
const countryPage = z.object({
  '@odata.count': z.int().positive(),
  value: z
    .array(z.object({ Code: z.string().trim().min(1), Title: z.string().trim().min(1) }))
    .nonempty(),
  error: z.never().optional(),
});

type CountryFilter = {
  codes: string[];
  skipped: string[];
  status: 'complete' | 'unavailable';
};

/** WHO labels have at least four letters. ME1, SDN736 and underscore identifiers stay literal. */
const isCountryLabel = (value: string) =>
  !value.includes('_') && /^(?:\P{L}*\p{L}){4}/u.test(value);

const countPage = z.object({
  '@odata.count': observationCount,
  value: z.tuple([]),
  error: z.never().optional(),
});

export class GhoService {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private indicatorCatalogCache: IndicatorCatalogCache | undefined;
  private inFlightCatalogLoad: InFlightCatalogLoad | undefined;

  constructor(_config: AppConfig, _storage: StorageService) {
    const serverCfg = getServerConfig();
    // Ensure base URL has no trailing slash for consistent concatenation
    this.baseUrl = serverCfg.baseUrl.replace(/\/$/, '');
    this.timeoutMs = serverCfg.requestTimeoutMs;
  }

  /** Fetch the indicator catalog with optional keyword search or exact-code lookup. */
  listIndicators(
    params: { query?: string; indicatorCode?: string; limit: number; offset: number },
    ctx: Context,
  ): Promise<{ indicators: Indicator[]; total: number }> {
    if (!params.indicatorCode && params.query !== undefined) {
      return this.searchIndicators(params.query, params.limit, params.offset, ctx);
    }
    return this.retry(ctx, 'GhoService.listIndicators', async (signal) => {
      const qs = new URLSearchParams({
        $top: String(params.limit),
        $skip: String(params.offset),
        $count: 'true',
        // Offset paging is only sound over a guaranteed order; the catalog's
        // unique key pins it by contract rather than by observed upstream behavior.
        $orderby: 'IndicatorCode',
      });
      if (params.indicatorCode) {
        // Exact match by code — codes are not substrings of names, so contains() fails here.
        qs.set('$filter', `IndicatorCode eq '${this.escapeODataString(params.indicatorCode)}'`);
      }
      const url = `${this.baseUrl}/Indicator?${qs}`;
      const data = await this.getJson<ODataEnvelope<RawIndicator>>(url, ctx, signal);
      const total = this.parseIndicatorCount(data);
      return {
        indicators: data.value.map((r) => ({
          indicatorCode: r.IndicatorCode,
          indicatorName: decodeIndicatorName(r.IndicatorName),
        })),
        total,
      };
    });
  }

  /**
   * Search the decoded, NFKC-normalized indicator catalog in memory. Validates the
   * query before touching the cache or network, and falls back to case-insensitive
   * exact code matching only when zero names match.
   */
  private async searchIndicators(
    query: string,
    limit: number,
    offset: number,
    ctx: Context,
  ): Promise<{ indicators: Indicator[]; total: number }> {
    const tokens = normalizeSearchText(decodeIndicatorName(query)).split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
      throw validationError(
        'Search query must contain at least one word. Supply a topic or indicator code.',
      );
    }
    if (ctx.signal.aborted) {
      throw requestCancelled('Request cancelled by the caller.');
    }
    const catalog = await this.getIndicatorCatalog(ctx);
    const uniqueTokens = tokens.length > 1 ? [...new Set(tokens)] : tokens;
    let matches = catalog.filter((entry) =>
      uniqueTokens.every((token) => entry.normalizedName.includes(token)),
    );
    if (matches.length === 0) {
      const exactCode = query.trim().toLowerCase();
      matches = catalog.filter((entry) => entry.indicatorCodeLower === exactCode);
    }
    const slice = matches.slice(offset, offset + limit);
    return {
      indicators: slice.map((entry) => ({
        indicatorCode: entry.indicatorCode,
        indicatorName: entry.indicatorName,
      })),
      total: matches.length,
    };
  }

  private getIndicatorCatalog(ctx: Context): Promise<readonly CachedIndicatorEntry[]> {
    if (this.indicatorCatalogCache && Date.now() < this.indicatorCatalogCache.expiresAt) {
      return Promise.resolve(this.indicatorCatalogCache.entries);
    }
    this.inFlightCatalogLoad ??= this.startCatalogLoad(ctx);
    return this.awaitCatalogLoad(this.inFlightCatalogLoad, ctx);
  }

  private startCatalogLoad(ctx: Context): InFlightCatalogLoad {
    const controller = new AbortController();
    let load!: InFlightCatalogLoad;
    const promise = (async (): Promise<CatalogLoadOutcome> => {
      try {
        const entries = await withRetry(
          ({ signal }) => this.fetchFullIndicatorCatalog(ctx, signal),
          {
            context: ctx,
            operation: 'GhoService.loadIndicatorCatalog',
            signal: controller.signal,
            maxDelayMs: this.timeoutMs,
          },
        );
        if (controller.signal.aborted) {
          return { ok: false, error: requestCancelled('Request cancelled by the caller.') };
        }
        this.indicatorCatalogCache = {
          entries,
          expiresAt: Date.now() + INDICATOR_CATALOG_TTL_MS,
        };
        return { ok: true, entries };
      } catch (error: unknown) {
        return { ok: false, error };
      } finally {
        if (this.inFlightCatalogLoad === load) {
          this.inFlightCatalogLoad = undefined;
        }
      }
    })();
    load = { controller, promise, waiters: 0 };
    return load;
  }

  private awaitCatalogLoad(
    load: InFlightCatalogLoad,
    ctx: Context,
  ): Promise<readonly CachedIndicatorEntry[]> {
    load.waiters++;
    return new Promise<readonly CachedIndicatorEntry[]>((resolve, reject) => {
      let settled = false;

      const leaveEarly = (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        load.waiters--;
        if (load.waiters === 0) {
          if (this.inFlightCatalogLoad === load) {
            this.inFlightCatalogLoad = undefined;
          }
          load.controller.abort();
        }
        reject(error);
      };

      const onAbort = () => leaveEarly(requestCancelled('Request cancelled by the caller.'));
      const timer = setTimeout(
        () =>
          leaveEarly(
            timeout(`GhoService.loadIndicatorCatalog timed out after ${this.timeoutMs}ms.`, {
              deadlineMs: this.timeoutMs,
            }),
          ),
        this.timeoutMs,
      );

      const cleanup = () => {
        clearTimeout(timer);
        ctx.signal.removeEventListener('abort', onAbort);
      };

      ctx.signal.addEventListener('abort', onAbort, { once: true });

      load.promise.then((outcome) => {
        if (settled) return;
        settled = true;
        cleanup();
        load.waiters--;
        if (outcome.ok) {
          resolve(outcome.entries);
        } else {
          reject(outcome.error);
        }
      });
    });
  }

  private async fetchFullIndicatorCatalog(
    ctx: Context,
    signal: AbortSignal,
  ): Promise<readonly CachedIndicatorEntry[]> {
    const qs = new URLSearchParams({
      $count: 'true',
      $orderby: 'IndicatorCode',
    });
    const url = `${this.baseUrl}/Indicator?${qs}`;
    const data = await this.getJson<ODataEnvelope<RawIndicator>>(url, ctx, signal);
    const total = this.parseIndicatorCount(data);
    if (data['@odata.nextLink'] != null || data.value.length !== total) {
      throw serviceUnavailable(
        'GHO API returned an incomplete indicator catalog and cannot be safely searched.',
        { retryable: false },
      );
    }
    const entries: CachedIndicatorEntry[] = new Array(data.value.length);
    for (let i = 0; i < data.value.length; i++) {
      const row = data.value[i];
      if (
        row == null ||
        typeof row.IndicatorCode !== 'string' ||
        typeof row.IndicatorName !== 'string'
      ) {
        throw serviceUnavailable('GHO API returned a malformed indicator catalog entry.', {
          retryable: false,
        });
      }
      const indicatorName = decodeIndicatorName(row.IndicatorName);
      entries[i] = {
        indicatorCode: row.IndicatorCode,
        indicatorCodeLower: row.IndicatorCode.toLowerCase(),
        indicatorName,
        normalizedName: normalizeSearchText(indicatorName),
      };
    }
    return entries;
  }

  private parseIndicatorCount(data: ODataEnvelope<RawIndicator>): number {
    if (data == null || typeof data !== 'object' || !Array.isArray(data.value)) {
      throw serviceUnavailable('GHO API returned an invalid indicator list response.', {
        retryable: false,
      });
    }
    const parsed = observationCount.safeParse(data['@odata.count']);
    if (!parsed.success) {
      throw serviceUnavailable('GHO API returned an indicator list without a valid @odata.count.', {
        retryable: false,
      });
    }
    return parsed.data;
  }

  /** Fetch all dimension type codes and titles. */
  listDimensions(ctx: Context): Promise<Dimension[]> {
    return this.retry(ctx, 'GhoService.listDimensions', async (signal) => {
      const url = `${this.baseUrl}/DIMENSION`;
      const data = await this.getJson<ODataEnvelope<RawDimension>>(url, ctx, signal);
      return data.value.map((d) => ({ code: d.Code, title: d.Title }));
    });
  }

  /**
   * Fetch one page of valid values for a dimension type, optionally narrowed to a
   * parent code and/or specific value codes. Whenever `total === 0`, probes
   * `GET /DIMENSION/{code}` to separate an existing empty or unmatched-filter
   * dimension from an unknown dimension (HTTP 404).
   */
  listDimensionValues(
    params: {
      dimensionCode: string;
      limit: number;
      offset: number;
      parentCode?: string;
      codes?: string[];
    },
    ctx: Context,
  ): Promise<{ values: DimensionValue[]; total: number }> {
    return this.retry(ctx, 'GhoService.listDimensionValues', async (signal) => {
      const qs = new URLSearchParams({
        $top: String(params.limit),
        $skip: String(params.offset),
        $count: 'true',
        // Offset paging is only sound over a guaranteed order. Code is unique and
        // non-null across every GHO dimension, so it is a total order on its own.
        $orderby: 'Code',
      });
      const filterParts: string[] = [];
      if (params.parentCode) {
        filterParts.push(`ParentCode eq '${this.escapeODataString(params.parentCode)}'`);
      }
      if (params.codes?.length) {
        const simpleCodes: string[] = [];
        const eqCodes: string[] = [];
        for (const code of params.codes) {
          // WHO's OData parser decodes `in (...)` items as JSON strings, rejecting doubled
          // apostrophes and unescaped backslashes while accepting `Code eq '...'`.
          if (code.includes("'") || code.includes('\\')) eqCodes.push(code);
          else simpleCodes.push(code);
        }
        const codeClauses: string[] = [];
        if (simpleCodes.length > 0) {
          codeClauses.push(`Code in (${simpleCodes.map((c) => `'${c}'`).join(',')})`);
        }
        for (const code of eqCodes) {
          codeClauses.push(`Code eq '${this.escapeODataString(code)}'`);
        }
        const codeFilter = codeClauses.join(' or ');
        filterParts.push(
          codeClauses.length > 1 && filterParts.length > 0 ? `(${codeFilter})` : codeFilter,
        );
      }
      if (filterParts.length > 0) {
        qs.set('$filter', filterParts.join(' and '));
      }
      const dimensionUrl = `${this.baseUrl}/DIMENSION/${this.encodePathSegment(params.dimensionCode, 'dimensionCode')}`;
      let query = qs.toString();
      if (query.length > WHO_QUERY_LIMIT_BYTES) query = query.replaceAll('%2C', ',');
      const valuesUrl = `${dimensionUrl}/DimensionValues?${query}`;
      const response = await this.fetchRaw(valuesUrl, ctx, signal);
      if (response.status === 404 && query.length > WHO_QUERY_LIMIT_BYTES) {
        throw validationError('The query exceeds the WHO query length limit and returned 404.', {
          reason: 'query_too_long',
        });
      }
      if (!response.ok) {
        throw await this.httpError(response, valuesUrl, ctx);
      }
      const data = await this.parseJsonBody<ODataEnvelope<RawDimensionValue>>(response, signal);
      if (data == null || typeof data !== 'object' || !Array.isArray(data.value)) {
        throw serviceUnavailable('GHO API returned an invalid dimension value response.', {
          retryable: false,
        });
      }
      const parsedTotal = observationCount.safeParse(data['@odata.count']);
      if (!parsedTotal.success) {
        throw serviceUnavailable(
          'GHO API returned a dimension page without a valid @odata.count.',
          {
            retryable: false,
          },
        );
      }
      const total = parsedTotal.data;
      if (total === 0) {
        const metadata = await this.fetchRaw(dimensionUrl, ctx, signal);
        if (metadata.status === 404) {
          const echoedDimension = wellFormed(params.dimensionCode);
          throw notFound(
            `Dimension "${echoedDimension}" not found in the GHO catalog. Use who_list_dimensions to discover valid dimension type codes.`,
            {
              reason: 'dimension_not_found',
              dimension: echoedDimension,
              recovery: {
                hint: 'Use who_list_dimensions to discover valid dimension type codes and retry with a correct code.',
              },
            },
          );
        }
        if (!metadata.ok) throw await this.httpError(metadata, dimensionUrl, ctx);
        await this.parseJsonBody<RawDimension>(metadata, signal);
      }
      return {
        values: data.value.map((v) => ({
          code: v.Code,
          label: decodeIndicatorName(v.Title),
          ...(v.ParentCode && { parentCode: v.ParentCode }),
          ...(v.ParentTitle && { parentLabel: decodeIndicatorName(v.ParentTitle) }),
          ...(v.ParentDimension && { parentDimension: v.ParentDimension }),
        })),
        total,
      };
    });
  }

  /**
   * Fetch dimension metadata for multiple indicator codes in parallel.
   * Returns a map of code → dimensions carrying an entry for every requested code; an
   * empty array means the upstream `IndicatorDimension` table holds no rows for it.
   * Many catalog indicators are in that state and still carry data, so an empty
   * array says nothing about whether the code exists —
   * callers resolve existence from the `Indicator` catalog instead.
   */
  async getIndicatorDimensions(
    indicatorCodes: string[],
    ctx: Context,
  ): Promise<Map<string, IndicatorDimensionEntry[]>> {
    const results = await Promise.all(
      indicatorCodes.map(async (code) => {
        const dims = await this.retry(
          ctx,
          `GhoService.getIndicatorDimensions(${code})`,
          async (signal) => {
            const qs = new URLSearchParams({
              $filter: `IndicatorCode eq '${this.escapeODataString(code)}'`,
            });
            const url = `${this.baseUrl}/IndicatorDimension?${qs}`;
            const data = await this.getJson<ODataEnvelope<RawIndicatorDimension>>(url, ctx, signal);
            return data.value
              .filter((d) => !INTERNAL_DIMENSIONS.has(d.Dimension))
              .map((d) => ({ dimension: d.Dimension, dimensionName: d.DimensionName }));
          },
        );
        return [code, dims] as const;
      }),
    );
    return new Map<string, IndicatorDimensionEntry[]>(results);
  }

  /** Resolve both identity signals in parallel, retaining requested order and original missing-code echoes. */
  async getIndicatorMetadata(
    indicatorCodes: string[],
    ctx: Context,
  ): Promise<{ indicators: IndicatorMetadata[]; notFound: string[] }> {
    const deadline = Date.now() + this.timeoutMs;
    const [dimensionMap, ...catalogs] = await Promise.all([
      this.getIndicatorDimensions(indicatorCodes, ctx),
      ...indicatorCodes.map(async (code) => ({
        code,
        ...(await this.listIndicators({ indicatorCode: code, limit: 1, offset: 0 }, ctx)),
      })),
    ]);
    const indicators: IndicatorMetadata[] = [];
    const missing: string[] = [];
    const availability = new Map<string, Availability>();
    for (const { code, indicators: catalogEntries } of catalogs) {
      const dimensions = dimensionMap.get(code) as IndicatorDimensionEntry[];
      const catalog = catalogEntries.find(
        (entry) => entry.indicatorCode.toLowerCase() === wellFormed(code).toLowerCase(),
      );
      if (!catalog && dimensions.length === 0) {
        missing.push(wellFormed(code));
        continue;
      }
      if (catalog) availability.set(catalog.indicatorCode, 'unknown');
      indicators.push({
        indicatorCode: catalog?.indicatorCode ?? wellFormed(code),
        indicatorName: catalog?.indicatorName ?? wellFormed(code),
        dimensions,
        availability: 'unknown',
      });
    }

    // Count only canonical catalog codes. All workers draw from the same queue and time budget.
    const remainingMs = deadline - Date.now();
    if (availability.size && remainingMs > 0) {
      const timer = new AbortController();
      const timeout = setTimeout(() => timer.abort(), remainingMs);
      const signal = AbortSignal.any([ctx.signal, timer.signal]);
      const codes = availability.keys();
      const worker = async () => {
        for (const code of codes) {
          if (signal.aborted) break;
          availability.set(code, await this.checkAvailability(code, ctx, signal));
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(4, availability.size) }, worker));
      } finally {
        clearTimeout(timeout);
      }
    }
    if (ctx.signal.aborted) throw requestCancelled('Request cancelled by the caller.');
    for (const indicator of indicators) {
      indicator.availability = availability.get(indicator.indicatorCode) ?? 'unknown';
      if (indicator.dimensions.length === 0)
        indicator.dimensionsNote = DIMENSIONS_UNAVAILABLE[indicator.availability];
    }
    return { indicators, notFound: missing };
  }

  /** One best-effort count. A failed probe must not replay the query or invalidate metadata. */
  private async checkAvailability(
    code: string,
    ctx: Context,
    signal: AbortSignal,
  ): Promise<Availability> {
    const qs = new URLSearchParams({ $count: 'true', $top: '0' });
    const url = `${this.baseUrl}/${this.encodePathSegment(code, 'indicatorCode')}?${qs}`;
    try {
      const result = countPage.safeParse(await this.getJson<unknown>(url, ctx, signal));
      if (!result.success) return 'unknown';
      return result.data['@odata.count'] === 0 ? 'empty' : 'available';
    } catch (error) {
      if (ctx.signal.aborted) throw requestCancelled('Request cancelled by the caller.');
      if (signal.aborted || error instanceof McpError) return 'unknown';
      throw error;
    }
  }

  /** A partial vocabulary cannot establish that a label has a unique match. */
  private async countryLabels(
    ctx: Context,
    signal: AbortSignal,
  ): Promise<Map<string, string | null> | undefined> {
    const labels = new Map<string, string | null>();
    const codes = new Set<string>();
    let total: number | undefined;
    do {
      const qs = new URLSearchParams({
        $top: String(MAX_PAGE_SIZE),
        $skip: String(codes.size),
        $count: 'true',
        $orderby: 'Code',
      });
      const url = `${this.baseUrl}/DIMENSION/COUNTRY/DimensionValues?${qs}`;
      const page = countryPage.safeParse(await this.getJson<unknown>(url, ctx, signal));
      if (!page.success) return;
      total ??= page.data['@odata.count'];
      if (total !== page.data['@odata.count']) return;
      for (const { Code, Title } of page.data.value) {
        const key = Code.toLowerCase();
        if (codes.has(key)) return;
        codes.add(key);
        const label = Title.toLowerCase();
        labels.set(label, labels.has(label) ? null : Code);
      }
    } while (codes.size < total);
    return codes.size === total ? labels : undefined;
  }

  private async resolveCountries(
    values: string[],
    ctx: Context,
    signal: AbortSignal,
  ): Promise<CountryFilter> {
    // Leave time for the observation query even if discovery stalls.
    const timer = new AbortController();
    const timeout = setTimeout(() => timer.abort(), this.timeoutMs / 2);
    let labels: Map<string, string | null> | undefined;
    try {
      labels = await this.countryLabels(ctx, AbortSignal.any([signal, timer.signal]));
    } catch (error) {
      signal.throwIfAborted();
      if (!timer.signal.aborted && !(error instanceof McpError)) throw error;
    } finally {
      clearTimeout(timeout);
    }
    const codes: string[] = [];
    const skipped: string[] = [];
    for (const value of values) {
      const code = isCountryLabel(value) ? labels?.get(value.trim().toLowerCase()) : value;
      if (code) codes.push(code);
      else skipped.push(wellFormed(value));
    }
    if (!codes.length) {
      if (!labels)
        throw serviceUnavailable('WHO COUNTRY lookup is unavailable.', {
          reason: 'country_lookup_unavailable',
          retryable: false,
        });
      throw validationError('No country label matched a unique WHO COUNTRY entry.', {
        reason: 'unresolved_country',
      });
    }
    return { codes, skipped, status: labels ? 'complete' : 'unavailable' };
  }

  /** Query data rows for an indicator with optional OData filters. */
  queryData(
    params: DataQueryParams,
    ctx: Context,
  ): Promise<{
    rows: DataRow[];
    totalRows?: number;
    truncated?: boolean;
    availability: Availability;
    countries?: CountryFilter;
  }> {
    let countries: CountryFilter | undefined;
    return this.retry(ctx, 'GhoService.queryData', async (signal) => {
      const indicatorPath = this.encodePathSegment(params.indicatorCode, 'indicatorCode');
      const filterParts: string[] = [];

      // Spatial filter: at most one of country/region/income group/caller-named type
      const codeList = (codes: string[]) =>
        codes.map((c) => `'${this.escapeODataString(c)}'`).join(',');
      if (params.countryCodes?.length) {
        if (!countries && params.countryCodes.some(isCountryLabel)) {
          countries = await this.resolveCountries(params.countryCodes, ctx, signal);
        }
        filterParts.push(
          `SpatialDimType eq 'COUNTRY' and SpatialDim in (${codeList(countries?.codes ?? params.countryCodes)})`,
        );
      } else if (params.regionCodes?.length) {
        filterParts.push(
          `SpatialDimType eq 'REGION' and SpatialDim in (${codeList(params.regionCodes)})`,
        );
      } else if (params.incomeGroupCodes?.length) {
        filterParts.push(
          `SpatialDimType eq 'WORLDBANKINCOMEGROUP' and SpatialDim in (${codeList(params.incomeGroupCodes)})`,
        );
      } else if (params.spatialType) {
        const typeClause = `SpatialDimType eq '${this.escapeODataString(params.spatialType)}'`;
        filterParts.push(
          params.spatialCodes?.length
            ? `${typeClause} and SpatialDim in (${codeList(params.spatialCodes)})`
            : typeClause,
        );
      }

      /**
       * Ask WHO for inclusive overlap in its own calendar. Converting January 1
       * to UTC can move it into December. Fall back per missing boundary.
       */
      if (params.yearFrom != null)
        filterParts.push(
          `(year(TimeDimensionEnd) ge ${params.yearFrom} or (TimeDimensionEnd eq null and TimeDim ge ${params.yearFrom}))`,
        );
      if (params.yearTo != null)
        filterParts.push(
          `(year(TimeDimensionBegin) le ${params.yearTo} or (TimeDimensionBegin eq null and TimeDim le ${params.yearTo}))`,
        );
      if (params.numericOnly) filterParts.push('NumericValue ne null');

      // Dim1 filter: sex takes precedence, then arbitrary dim1_value
      if (params.sex) {
        filterParts.push(`Dim1Type eq 'SEX' and Dim1 eq '${this.escapeODataString(params.sex)}'`);
      } else if (params.dim1Value) {
        filterParts.push(`Dim1 eq '${this.escapeODataString(params.dim1Value)}'`);
      }
      if (params.dim2Value)
        filterParts.push(`Dim2 eq '${this.escapeODataString(params.dim2Value)}'`);
      if (params.dim3Value)
        filterParts.push(`Dim3 eq '${this.escapeODataString(params.dim3Value)}'`);
      if (params.dataSource)
        filterParts.push(`DataSourceDim eq '${this.escapeODataString(params.dataSource)}'`);

      // Field selection
      const selectFields = [
        'IndicatorCode',
        'SpatialDimType',
        'SpatialDim',
        'TimeDim',
        'TimeDimensionValue',
        'ParentLocation',
        'ParentLocationCode',
        'Dim1Type',
        'Dim1',
        'Dim2Type',
        'Dim2',
        'Dim3Type',
        'Dim3',
        'DataSourceDimType',
        'DataSourceDim',
        'NumericValue',
        'Value',
        'Comments',
        ...(params.includeUncertainty ? ['Low', 'High'] : []),
      ];

      const qs = new URLSearchParams({
        $top: String(params.limit),
        $skip: String(params.offset),
        $count: 'true',
        $select: selectFields.join(','),
        $orderby: params.orderBy,
      });
      if (filterParts.length > 0) {
        qs.set('$filter', filterParts.join(' and '));
      }

      /**
       * URLSearchParams emits ASCII. Literal commas decode identically and save
       * two bytes each. Only fetch full rows when the projection still won't fit.
       */
      let query = qs.toString();
      if (query.length > WHO_QUERY_LIMIT_BYTES) query = query.replaceAll('%2C', ',');
      if (query.length > WHO_QUERY_LIMIT_BYTES) {
        qs.delete('$select');
        query = qs.toString().replaceAll('%2C', ',');
      }
      const url = `${this.baseUrl}/${indicatorPath}?${query}`;
      const response = await this.fetchRaw(url, ctx, signal);

      if (response.status === 404) {
        if (query.length > WHO_QUERY_LIMIT_BYTES) {
          throw validationError('The query exceeds the WHO query length limit and returned 404.', {
            reason: 'query_too_long',
          });
        }
        throw notFound(`Indicator code "${params.indicatorCode}" not found in the GHO catalog.`, {
          reason: 'indicator_not_found',
          indicatorCode: wellFormed(params.indicatorCode),
        });
      }

      if (!response.ok && response.status !== 400) throw await this.httpError(response, url, ctx);

      // HTTP 400 can carry a diagnostic OData envelope: read it before classifying
      // that status so the upstream's specific explanation survives. A non-JSON 400
      // has no diagnostic to preserve and keeps its HTTP classification instead of
      // retrying a parse failure. Other non-2xx statuses were classified above.
      const data = await this.parseJsonBody<ODataEnvelope<RawDataRow>>(response, signal).catch(
        async (err: unknown) => {
          if (signal.aborted) throw err;
          if (response.ok) throw err;
          throw await this.httpError(response, url, ctx);
        },
      );

      // GHO API returns {"error": {...}} when the OData query is rejected (e.g. malformed filter).
      if ('error' in data) {
        const oErr = (data as { error: { message?: string } }).error;
        ctx.log.warning('GHO API rejected the OData query', { url });
        throw serviceUnavailable(oErr.message ?? 'GHO API returned an OData error response.', {
          reason: 'invalid_query',
          // A rejected query is deterministic — withRetry's defaultIsTransient honors
          // this flag ahead of the code lookup, so it fails on the first attempt
          // instead of burning the full ServiceUnavailable retry budget.
          retryable: false,
        });
      }

      // A JSON HTTP 400 without an OData error envelope retains its status mapping.
      if (!response.ok) {
        throw await this.httpError(response, url, ctx);
      }

      const rows = data.value.map((r) => this.normalizeRow(r, params.includeUncertainty));
      const totalRows = observationCount.safeParse(data['@odata.count']).data;
      const end = params.offset + rows.length;
      if (totalRows === undefined || (rows.length > 0 && totalRows < end))
        return {
          rows,
          ...(countries && { countries }),
          availability: rows.length ? 'available' : 'unknown',
        };
      let availability: Availability = 'available';
      if (totalRows === 0) {
        availability = filterParts.length
          ? await this.checkAvailability(params.indicatorCode, ctx, signal)
          : 'empty';
      }
      return {
        rows,
        ...(countries && { countries }),
        totalRows,
        truncated: end < totalRows,
        availability,
      };
    });
  }

  private normalizeRow(r: RawDataRow, includeUncertainty: boolean): DataRow {
    return {
      indicatorCode: r.IndicatorCode,
      ...(r.TimeDim != null && { year: r.TimeDim }),
      ...(r.TimeDimensionValue &&
        (r.TimeDim == null || r.TimeDimensionValue !== String(r.TimeDim)) && {
          period: r.TimeDimensionValue,
        }),
      ...(r.SpatialDimType && { spatialDimType: r.SpatialDimType }),
      ...(r.SpatialDim && { spatialDim: r.SpatialDim }),
      // Upstream carries no label for the row's own spatial entity — ParentLocation is
      // the WHO region the row sits under, null on rows that are themselves a region or
      // an income group. Resolving SpatialDim to a name needs a who_list_dimension_values join.
      ...(r.ParentLocation && { parentLocation: r.ParentLocation }),
      ...(r.ParentLocationCode && { parentLocationCode: r.ParentLocationCode }),
      ...(r.Dim1Type && { dim1Type: r.Dim1Type }),
      ...(r.Dim1 && { dim1: r.Dim1 }),
      ...(r.Dim2Type && { dim2Type: r.Dim2Type }),
      ...(r.Dim2 && { dim2: r.Dim2 }),
      ...(r.Dim3Type && { dim3Type: r.Dim3Type }),
      ...(r.Dim3 && { dim3: r.Dim3 }),
      // Estimates from different surveys can share every other coordinate of a row.
      ...(r.DataSourceDimType && { dataSourceDimType: r.DataSourceDimType }),
      ...(r.DataSourceDim && { dataSourceDim: r.DataSourceDim }),
      ...(r.NumericValue != null && { numericValue: r.NumericValue }),
      ...(includeUncertainty && r.Low != null && { low: r.Low }),
      ...(includeUncertainty && r.High != null && { high: r.High }),
      ...(r.Value && { displayValue: r.Value }),
      ...(r.Comments && { comments: r.Comments }),
    };
  }

  /** Bound every attempt, body read, and backoff by one service-operation deadline. */
  private async retry<T>(
    ctx: Context,
    operation: string,
    run: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    try {
      return await withRetry(({ signal }) => run(signal), {
        context: ctx,
        operation,
        signal: ctx.signal,
        deadlineMs: this.timeoutMs,
      });
    } catch (err: unknown) {
      if (ctx.signal.aborted) throw requestCancelled('Request cancelled by the caller.');
      throw err;
    }
  }

  /** Fetch headers with the retry boundary's signal; callers classify HTTP statuses. */
  private async fetchRaw(url: string, ctx: Context, signal: AbortSignal): Promise<Response> {
    try {
      signal.throwIfAborted();
      return await fetch(url, { signal });
    } catch (err: unknown) {
      if (signal.aborted) throw signal.reason;
      ctx.log.warning('Network error contacting the GHO API', { url });
      throw serviceUnavailable('Network error contacting the GHO API.', undefined, {
        cause: err,
      });
    }
  }

  /** Internal: fetch JSON from a URL and parse the OData envelope. Throws on non-2xx. */
  private async getJson<T>(url: string, ctx: Context, signal: AbortSignal): Promise<T> {
    const response = await this.fetchRaw(url, ctx, signal);
    if (!response.ok) {
      throw await this.httpError(response, url, ctx);
    }
    return this.parseJsonBody<T>(response, signal);
  }

  /**
   * Internal: the single classification point for a non-2xx upstream response, shared
   * by every request path so retryability is decided in one place.
   */
  private httpError(response: Response, url: string, ctx: Context): Promise<McpError> {
    ctx.log.warning('GHO API returned a non-2xx status', { url, status: response.status });
    return httpErrorFromResponse(response, {
      service: 'GHO API',
      // The HTTP 400 body may already be consumed; arbitrary upstream error text
      // stays off client-facing surfaces, apart from the explicit OData diagnostic.
      captureBody: false,
      // Retryability is left to the framework's default status mapping: the 5xx range is
      // transient — ServiceUnavailable for the range, Timeout for 504, both in withRetry's
      // transient set — with 501 opting out in band via data.retryable, since a method the
      // upstream does not implement answers the same way every time. 4xx keeps the
      // fail-fast mapping, and response.url stays off client-facing data while
      // includeUrl is unset.
    });
  }

  /**
   * Internal: read a response body as JSON. The upstream serves an HTML error page
   * under some failure modes, so sniff for that first — otherwise it surfaces as a
   * JSON syntax error rather than as the service being unavailable.
   */
  private async parseJsonBody<T>(response: Response, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    const text = await response.text().catch((cause: unknown) => {
      signal.throwIfAborted();
      throw serviceUnavailable('Could not read the GHO API response body.', undefined, { cause });
    });
    signal.throwIfAborted();
    if (/^\s*<(!DOCTYPE\s+html|html[\s>])/i.test(text)) {
      throw serviceUnavailable(
        'GHO API returned HTML instead of JSON — possibly rate-limited or temporarily unavailable.',
      );
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw serviceUnavailable('GHO API returned unparseable response.');
    }
  }

  /** Escape single quotes in OData string values. */
  private escapeODataString(value: string): string {
    return value.replace(/'/g, "''");
  }

  /**
   * Encode a caller-supplied identifier into a URL path segment.
   *
   * `encodeURIComponent` throws `URIError` on an unpaired UTF-16 surrogate, and only the
   * identifiers that reach a path segment are exposed to it — every other caller value
   * goes through `URLSearchParams`, which substitutes U+FFFD instead of throwing. A raw
   * `URIError` is not an `McpError`, so `withRetry`'s default predicate reads it as
   * transient and spends the whole budget on input that can never succeed; a
   * `ValidationError` is outside the transient set and fails on the attempt that raised
   * it. The rejected value is deliberately absent from the message and data — the caller
   * sent it, and echoing it back puts an unpaired surrogate on the wire.
   */
  private encodePathSegment(value: string, field: string): string {
    try {
      return encodeURIComponent(value);
    } catch {
      throw validationError(
        `The ${field} value cannot be encoded into a request URL — it contains an unpaired UTF-16 surrogate.`,
        {
          reason: 'malformed_identifier',
          field,
          recovery: {
            hint: `Re-send ${field} as text with no unpaired UTF-16 surrogate — GHO codes are ASCII letters, digits, and underscores.`,
          },
        },
      );
    }
  }
}

// --- Init/accessor pattern ---

let _service: GhoService | undefined;

export function initGhoService(config: AppConfig, storage: StorageService): void {
  _service = new GhoService(config, storage);
}

export function getGhoService(): GhoService {
  if (!_service) {
    throw new Error('GhoService not initialized — call initGhoService() in setup()');
  }
  return _service;
}
