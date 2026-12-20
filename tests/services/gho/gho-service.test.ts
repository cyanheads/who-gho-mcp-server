/**
 * @fileoverview Service-level tests for GhoService — the real OData query-string
 * construction and the withRetry/defaultIsTransient interaction, exercised against
 * a stubbed upstream. Every other test in this repo mocks getGhoService() wholesale
 * and therefore never sees the request this service actually builds.
 * @module tests/services/gho/gho-service.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createInMemoryStorage,
  createMockContext,
  type FetchMockHarness,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeIndicatorName } from '@/services/gho/decode-indicator-name.js';
import { GhoService } from '@/services/gho/gho-service.js';

const BASE = 'https://ghoapi.azureedge.net/api';

const newService = () => new GhoService({} as AppConfig, createInMemoryStorage());

/** Query params of the nth captured upstream request. */
const paramsOf = (http: FetchMockHarness, index = 0): URLSearchParams =>
  new URL(http.calls[index]!.request.url).searchParams;

const dataRow = {
  IndicatorCode: 'WHOSIS_000001',
  SpatialDimType: 'COUNTRY',
  SpatialDim: 'JPN',
  TimeDim: 2021,
  NumericValue: 84.5,
  Value: '84.5',
};

const countryDataRow = {
  ...dataRow,
  ParentLocation: 'Western Pacific',
  ParentLocationCode: 'WPR',
};

const regionDataRow = {
  IndicatorCode: 'WHOSIS_000001',
  SpatialDimType: 'REGION',
  SpatialDim: 'EUR',
  TimeDim: 2021,
  NumericValue: 79.3,
  Value: '79.3',
  ParentLocation: null,
  ParentLocationCode: null,
};

const countryValue = {
  Code: 'JPN',
  Title: 'Japan',
  ParentCode: 'WPR',
  ParentTitle: 'Western Pacific',
  ParentDimension: 'REGION',
};

/**
 * A lone high surrogate — a legal JavaScript string with no UTF-8 encoding, so
 * `encodeURIComponent` throws `URIError` on it. Only the two identifiers that reach a
 * URL path segment are exposed to that; `URLSearchParams` substitutes U+FFFD instead.
 */
const LONE_SURROGATE = '\uD800';

const DESC_ORDER = 'TimeDim desc,SpatialDim,Dim1,Id';
const ASC_ORDER = 'TimeDim asc,SpatialDim,Dim1,Id';

const baseQueryParams = {
  indicatorCode: 'WHOSIS_000001',
  includeUncertainty: false,
  limit: 200,
  offset: 0,
  orderBy: DESC_ORDER,
};

/** The rejection the service throws: message plus the structured `data` payload. */
type ServiceError = { code?: number; message?: string; data?: Record<string, unknown> };

/**
 * Drives withRetry's backoff sleeps to completion under fake timers, returning the
 * rejection — `undefined` when the call resolved instead.
 */
const settle = async (promise: Promise<unknown>): Promise<ServiceError | undefined> => {
  const caught = promise.then(
    () => undefined,
    (error: unknown) => error as ServiceError,
  );
  await vi.runAllTimersAsync();
  return caught;
};

/** The OData envelope the live API returns for a rejected query (verified HTTP 400). */
const odataRejection = () =>
  Response.json(
    {
      error: {
        code: '',
        message:
          "The query specified in the URI is not valid. Invalid JSON. A comma character ',' was expected in scope 'Array'.",
      },
    },
    { status: 400 },
  );

/**
 * The diagnostic the live API returns for a malformed `$filter` (verified HTTP 400).
 * Its message text is the error quality an early `!response.ok` check would discard.
 */
const odataFilterRejection = () =>
  Response.json(
    {
      error: {
        code: '',
        message: "There is an unterminated literal at position 20 in 'SpatialDim eq 'J'PN''.",
      },
    },
    { status: 400 },
  );

describe('GhoService — request construction', () => {
  let http: FetchMockHarness;

  beforeEach(() => {
    http = createFetchMock();
    http.install();
  });

  afterEach(() => {
    http.restore();
  });

  it('keeps exact-code lookup independent of names and preserves an empty past-end page', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/Indicator?`),
      respond: () => Response.json({ '@odata.count': 1, value: [] }),
    });
    const result = await newService().listIndicators(
      { indicatorCode: "ODD'CODE", query: 'ignored name', limit: 1, offset: 2 },
      createMockContext(),
    );
    expect(result).toEqual({ indicators: [], total: 1 });
    expect(paramsOf(http).get('$filter')).toBe("IndicatorCode eq 'ODD''CODE'");
    expect(paramsOf(http).get('$skip')).toBe('2');
    expect(http.calls).toHaveLength(1);
  });

  it('queryData sends $top, $count, and $select against the indicator-data endpoint', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: () => Response.json({ '@odata.count': 1, value: [dataRow] }),
    });

    const result = await newService().queryData(baseQueryParams, createMockContext());

    expect(result.rows).toHaveLength(1);
    expect(result.totalRows).toBe(1);

    const params = paramsOf(http);
    expect(params.get('$top')).toBe('200');
    expect(params.get('$count')).toBe('true');
    expect(params.get('$select')).toContain('NumericValue');
  });

  it.each([DESC_ORDER, ASC_ORDER])(
    'keeps annual and undated nonnumeric rows under %s',
    async (orderBy) => {
      http.route({
        match: () => true,
        respond: () =>
          Response.json({
            value: [
              { ...dataRow, TimeDimensionValue: '2021', NumericValue: 0 },
              {
                IndicatorCode: 'WHOSIS_000001',
                TimeDim: null,
                TimeDimensionValue: null,
                NumericValue: null,
              },
            ],
          }),
      });
      const { rows } = await newService().queryData(
        { ...baseQueryParams, orderBy },
        createMockContext(),
      );
      expect(paramsOf(http).has('$filter')).toBe(false);
      expect(rows[0]).toMatchObject({ year: 2021, numericValue: 0 });
      expect(rows[0]).not.toHaveProperty('period');
      expect(rows[1]).toEqual({ indicatorCode: 'WHOSIS_000001' });
    },
  );

  it('selects the published period and keeps it independent of TimeDim', async () => {
    http.route({
      match: () => true,
      respond: () =>
        Response.json({
          value: [
            { IndicatorCode: 'SP_DYN_MRBF18', TimeDim: 2017, TimeDimensionValue: '2010-2017' },
            { IndicatorCode: 'OTHER', TimeDimensionValue: '2017' },
            { IndicatorCode: 'OTHER', TimeDim: 2016, TimeDimensionValue: '2017' },
            { IndicatorCode: 'OTHER', TimeDim: 2016, TimeDimensionValue: '' },
          ],
        }),
    });
    const { rows } = await newService().queryData(
      { ...baseQueryParams, yearTo: 2010 },
      createMockContext(),
    );
    expect(paramsOf(http).get('$select')?.split(',')).toContain('TimeDimensionValue');
    expect(paramsOf(http).get('$filter')).toBe(
      '(year(TimeDimensionBegin) le 2010 or (TimeDimensionBegin eq null and TimeDim le 2010))',
    );
    expect(rows).toEqual([
      { indicatorCode: 'SP_DYN_MRBF18', year: 2017, period: '2010-2017' },
      { indicatorCode: 'OTHER', period: '2017' },
      { indicatorCode: 'OTHER', year: 2016, period: '2017' },
      { indicatorCode: 'OTHER', year: 2016 },
    ]);
  });

  it('queryData selects both parent-location fields (#15)', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: () => Response.json({ '@odata.count': 1, value: [countryDataRow] }),
    });

    await newService().queryData(baseQueryParams, createMockContext());

    const select = paramsOf(http).get('$select')!.split(',');
    // $select is a whitelist: a field missing here never reaches normalizeRow at all.
    expect(select).toContain('ParentLocation');
    expect(select).toContain('ParentLocationCode');
  });

  it('queryData names the parent region fields for what they hold (#15)', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: () => Response.json({ '@odata.count': 1, value: [countryDataRow] }),
    });

    const result = await newService().queryData(baseQueryParams, createMockContext());

    expect(result.rows[0]).toMatchObject({
      spatialDim: 'JPN',
      parentLocation: 'Western Pacific',
      parentLocationCode: 'WPR',
    });
    // spatialLabel read as a name for the row's own entity while holding its parent's.
    expect(result.rows[0]).not.toHaveProperty('spatialLabel');
  });

  it('queryData omits both parent fields on a region row rather than emitting nulls (#15)', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: () => Response.json({ '@odata.count': 1, value: [regionDataRow] }),
    });

    const result = await newService().queryData(baseQueryParams, createMockContext());

    // Upstream serves null for both on a row whose spatial dimension is itself a region.
    expect(result.rows[0]).toMatchObject({ spatialDim: 'EUR', spatialDimType: 'REGION' });
    expect(result.rows[0]).not.toHaveProperty('parentLocation');
    expect(result.rows[0]).not.toHaveProperty('parentLocationCode');
  });

  it('queryData omits both parent fields on an income-group row (#15)', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: () =>
        Response.json({
          '@odata.count': 1,
          value: [
            {
              ...regionDataRow,
              SpatialDimType: 'WORLDBANKINCOMEGROUP',
              SpatialDim: 'WB_HI',
            },
          ],
        }),
    });

    const result = await newService().queryData(baseQueryParams, createMockContext());

    expect(result.rows[0]).toMatchObject({ spatialDim: 'WB_HI' });
    expect(result.rows[0]).not.toHaveProperty('parentLocation');
    expect(result.rows[0]).not.toHaveProperty('parentLocationCode');
  });

  it('queryData carries the parent fields per row across a mixed page (#15)', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: () => Response.json({ '@odata.count': 2, value: [countryDataRow, regionDataRow] }),
    });

    const result = await newService().queryData(baseQueryParams, createMockContext());

    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]?.parentLocationCode).toBe('WPR');
    expect(result.rows[1]?.parentLocationCode).toBeUndefined();
  });

  it('queryData escapes an apostrophe in a country code by doubling it (closed #3 regression)', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: () => Response.json({ '@odata.count': 0, value: [] }),
    });

    await newService().queryData(
      { ...baseQueryParams, countryCodes: ["JPN'"] },
      createMockContext(),
    );

    expect(paramsOf(http).get('$filter')).toBe(
      "SpatialDimType eq 'COUNTRY' and SpatialDim in ('JPN''')",
    );
  });

  it('queryData emits $orderby alongside $skip, terminating in the unique Id tiebreak', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: () => Response.json({ '@odata.count': 12936, value: [dataRow] }),
    });

    await newService().queryData({ ...baseQueryParams, offset: 400 }, createMockContext());

    const params = paramsOf(http);
    expect(params.get('$skip')).toBe('400');
    expect(params.get('$orderby')).toBe(DESC_ORDER);
    expect(params.get('$orderby')!.endsWith(',Id')).toBe(true);
  });

  it('queryData emits the ascending ordering when asked for it', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: () => Response.json({ '@odata.count': 12936, value: [dataRow] }),
    });

    await newService().queryData({ ...baseQueryParams, orderBy: ASC_ORDER }, createMockContext());

    expect(paramsOf(http).get('$orderby')).toBe(ASC_ORDER);
  });

  it('queryData reports truncation from the page position, not the bare total', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: () => Response.json({ '@odata.count': 3, value: [dataRow, dataRow] }),
    });

    const result = await newService().queryData(
      { ...baseQueryParams, limit: 2, offset: 1 },
      createMockContext(),
    );

    // offset 1 + 2 rows === 3 total: the page reaches the end, so nothing is truncated,
    // even though totalRows (3) exceeds the limit (2).
    expect(result.truncated).toBe(false);
  });

  it('listIndicators sends $orderby=IndicatorCode whenever $skip is sent', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/Indicator?`),
      respond: () =>
        Response.json({
          '@odata.count': 31,
          value: [{ IndicatorCode: 'CHILDMORT5TO14', IndicatorName: 'Mortality 5-14' }],
        }),
    });

    const result = await newService().listIndicators({ limit: 2, offset: 2 }, createMockContext());

    expect(result.total).toBe(31);
    const params = paramsOf(http);
    expect(params.get('$top')).toBe('2');
    expect(params.get('$skip')).toBe('2');
    expect(params.get('$orderby')).toBe('IndicatorCode');
    expect(params.has('$filter')).toBe(false);
  });

  it('listDimensionValues sends $top, $skip, $count, and a total $orderby=Code', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION/COUNTRY/DimensionValues`),
      respond: () => Response.json({ '@odata.count': 234, value: [countryValue] }),
    });

    const result = await newService().listDimensionValues(
      { dimensionCode: 'COUNTRY', limit: 100, offset: 20 },
      createMockContext(),
    );

    expect(result.values).toHaveLength(1);
    expect(result.values[0]).toMatchObject({ code: 'JPN', label: 'Japan', parentCode: 'WPR' });
    expect(result.total).toBe(234);

    const params = paramsOf(http);
    expect(params.get('$top')).toBe('100');
    expect(params.get('$skip')).toBe('20');
    expect(params.get('$count')).toBe('true');
    // Code is unique and non-null across every GHO dimension, so it is a total
    // order — without it $skip pages over an order the upstream never promised.
    expect(params.get('$orderby')).toBe('Code');
    expect(params.get('$filter')).toBeNull();
  });

  it('listDimensionValues sends a ParentCode filter with the apostrophe doubled', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION/COUNTRY/DimensionValues`),
      respond: () => Response.json({ '@odata.count': 0, value: [] }),
    });
    http.route({
      match: `${BASE}/DIMENSION/COUNTRY`,
      respond: () => Response.json({ Code: 'COUNTRY', Title: 'Country' }),
    });

    const result = await newService().listDimensionValues(
      { dimensionCode: 'COUNTRY', limit: 100, offset: 0, parentCode: "EU'R" },
      createMockContext(),
    );

    expect(result).toEqual({ values: [], total: 0 });
    expect(paramsOf(http).get('$filter')).toBe("ParentCode eq 'EU''R'");
  });

  it('getIndicatorDimensions fans out one filtered request per code', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/IndicatorDimension?`),
      respond: () =>
        Response.json({
          value: [
            { Dimension: 'COUNTRY', DimensionName: 'Country', IndicatorCode: 'WHOSIS_000001' },
            { Dimension: 'PUBLISHSTATE', DimensionName: 'Publish State', IndicatorCode: 'X' },
          ],
        }),
    });

    const map = await newService().getIndicatorDimensions(
      ['WHOSIS_000001', "ODD'CODE"],
      createMockContext(),
    );

    expect(http.calls).toHaveLength(2);
    expect(paramsOf(http, 0).get('$filter')).toBe("IndicatorCode eq 'WHOSIS_000001'");
    // Apostrophes are doubled before reaching the upstream filter.
    expect(paramsOf(http, 1).get('$filter')).toBe("IndicatorCode eq 'ODD''CODE'");
    // PUBLISHSTATE is an internal publishing state, never a user-filterable dimension.
    expect(map.get('WHOSIS_000001')).toEqual([{ dimension: 'COUNTRY', dimensionName: 'Country' }]);
  });

  it('getIndicatorDimensions maps a code with only internal rows to an empty array, not absence', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/IndicatorDimension?`),
      respond: () =>
        Response.json({
          value: [
            {
              Dimension: 'PUBLISHSTATE',
              DimensionName: 'Publish State',
              IndicatorCode: 'CHILDMORT10TO19',
            },
          ],
        }),
    });

    const map = await newService().getIndicatorDimensions(['CHILDMORT10TO19'], createMockContext());

    // Absence from the map used to mean "no dimension rows", which callers read as
    // "the indicator does not exist". Every requested code now gets an entry, so the
    // map answers only the dimension question and existence is resolved elsewhere.
    expect(map.has('CHILDMORT10TO19')).toBe(true);
    expect(map.get('CHILDMORT10TO19')).toEqual([]);
  });

  it('getIndicatorDimensions maps a code with no upstream rows at all to an empty array', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/IndicatorDimension?`),
      respond: () => Response.json({ value: [] }),
    });

    const map = await newService().getIndicatorDimensions(
      ['PHE_HHAIR_PROP_POP_CLEAN_FUELS'],
      createMockContext(),
    );

    expect(map.get('PHE_HHAIR_PROP_POP_CLEAN_FUELS')).toEqual([]);
  });

  it('percent-encodes an indicator code into the path segment it occupies', async () => {
    http.route({
      match: (req) => req.url.startsWith(BASE),
      respond: () => Response.json({ '@odata.count': 0, value: [] }),
    });

    await newService().queryData(
      { ...baseQueryParams, indicatorCode: 'A B/C' },
      createMockContext(),
    );

    // The code is a path segment, not a query value: a bare slash would otherwise
    // address a different collection entirely.
    expect(new URL(http.calls[0]!.request.url).pathname).toBe('/api/A%20B%2FC');
  });

  it('percent-encodes a dimension code into the path segment it occupies', async () => {
    http.route({
      match: (req) => req.url.startsWith(BASE),
      respond: () => Response.json({ '@odata.count': 0, value: [] }),
    });

    await newService().listDimensionValues(
      { dimensionCode: 'A B/C', limit: 100, offset: 0 },
      createMockContext(),
    );

    expect(new URL(http.calls[0]!.request.url).pathname).toBe(
      '/api/DIMENSION/A%20B%2FC/DimensionValues',
    );
  });

  it('encodes an astral character in a path identifier rather than rejecting it (#18)', async () => {
    http.route({
      match: (req) => req.url.startsWith(BASE),
      respond: () => Response.json({ '@odata.count': 0, value: [] }),
    });

    // A paired surrogate is well-formed UTF-16 and encodes fine — only an unpaired
    // one is rejected, so the guard must not reach for the whole surrogate range.
    await newService().listDimensionValues(
      { dimensionCode: '\u{1F600}', limit: 100, offset: 0 },
      createMockContext(),
    );

    expect(new URL(http.calls[0]!.request.url).pathname).toBe(
      '/api/DIMENSION/%F0%9F%98%80/DimensionValues',
    );
  });

  it.each([
    [
      'listDimensionValues parentCode',
      (svc: GhoService, ctx: Context) =>
        svc.listDimensionValues(
          { dimensionCode: 'COUNTRY', limit: 100, offset: 0, parentCode: LONE_SURROGATE },
          ctx,
        ),
    ],
    [
      'queryData countryCodes',
      (svc: GhoService, ctx: Context) =>
        svc.queryData({ ...baseQueryParams, countryCodes: [LONE_SURROGATE] }, ctx),
    ],
    [
      'listIndicators indicatorCode',
      (svc: GhoService, ctx: Context) =>
        svc.listIndicators({ indicatorCode: LONE_SURROGATE, limit: 1, offset: 0 }, ctx),
    ],
    [
      'getIndicatorDimensions code',
      (svc: GhoService, ctx: Context) => svc.getIndicatorDimensions([LONE_SURROGATE], ctx),
    ],
  ])(
    'reaches the upstream with a lone surrogate in %s — query values are not path segments (#18)',
    async (_name, call) => {
      http.route({
        match: (req) => req.url.startsWith(BASE),
        respond: () => Response.json({ '@odata.count': 0, value: [] }),
      });

      await call(newService(), createMockContext());

      // URLSearchParams substitutes U+FFFD for an unpaired surrogate instead of
      // throwing, so these fields carry no fail-fast obligation.
      expect(http.calls).toHaveLength(
        _name === 'listDimensionValues parentCode' || _name === 'queryData countryCodes' ? 2 : 1,
      );
      expect(http.calls[0]!.request.url).toContain('%EF%BF%BD');
    },
  );
});

describe('GhoService — data-source coordinate and aggregate spatial types (#39, #40)', () => {
  let http: FetchMockHarness;

  beforeEach(() => {
    http = createFetchMock();
    http.install();
  });

  afterEach(() => {
    http.restore();
  });

  const serve = (value: unknown[]) =>
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: () => Response.json({ '@odata.count': value.length, value }),
    });

  const filterOf = () => paramsOf(http).get('$filter');

  /** Two estimates for one country, year and sex that differ only in their source survey. */
  const sourcedRow = (dataSourceDim: string | null, numericValue: number) => ({
    ...countryDataRow,
    Dim1Type: 'SEX',
    Dim1: 'SEX_BTSX',
    DataSourceDimType: 'DATASOURCE',
    DataSourceDim: dataSourceDim,
    NumericValue: numericValue,
    Value: String(numericValue),
  });

  it('characterizes a row served with null data-source fields as carrying neither', async () => {
    serve([{ ...dataRow, DataSourceDimType: null, DataSourceDim: null }]);

    const result = await newService().queryData(baseQueryParams, createMockContext());

    expect(result.rows).toEqual([
      {
        indicatorCode: 'WHOSIS_000001',
        year: 2021,
        spatialDimType: 'COUNTRY',
        spatialDim: 'JPN',
        numericValue: 84.5,
        displayValue: '84.5',
      },
    ]);
  });

  it('selects both data-source fields and keeps each source on its own row', async () => {
    serve([
      sourcedRow('DATASOURCE_NLIS_312831', 16.7),
      sourcedRow('DATASOURCE_NLIS_311568', 18.8),
      // Sparse upstream variant: a type without a code keeps only the type.
      sourcedRow(null, 17.1),
    ]);

    const result = await newService().queryData(baseQueryParams, createMockContext());

    // $select is a whitelist — without these two names the upstream never sends the fields.
    expect(paramsOf(http).get('$select')!.split(',')).toEqual(
      expect.arrayContaining(['DataSourceDimType', 'DataSourceDim']),
    );
    expect(
      result.rows.map((row) => [row.dataSourceDimType, row.dataSourceDim, row.numericValue]),
    ).toEqual([
      ['DATASOURCE', 'DATASOURCE_NLIS_312831', 16.7],
      ['DATASOURCE', 'DATASOURCE_NLIS_311568', 18.8],
      ['DATASOURCE', undefined, 17.1],
    ]);
    expect(result.rows[2]).not.toHaveProperty('dataSourceDim');
  });

  it('appends the data-source predicate after every existing clause, apostrophes doubled', async () => {
    serve([]);

    await newService().queryData(
      {
        ...baseQueryParams,
        countryCodes: ['BGD'],
        yearFrom: 1992,
        yearTo: 1992,
        sex: 'SEX_BTSX',
        dim2Value: 'AGEGROUP_YEARS0-4',
        dim3Value: 'CHILDCAUSE_CH9',
        dataSource: "DATASOURCE_NLIS'312831",
      },
      createMockContext(),
    );

    expect(filterOf()).toBe(
      "SpatialDimType eq 'COUNTRY' and SpatialDim in ('BGD') and (year(TimeDimensionEnd) ge 1992 or (TimeDimensionEnd eq null and TimeDim ge 1992)) and (year(TimeDimensionBegin) le 1992 or (TimeDimensionBegin eq null and TimeDim le 1992)) and Dim1Type eq 'SEX' and Dim1 eq 'SEX_BTSX' and Dim2 eq 'AGEGROUP_YEARS0-4' and Dim3 eq 'CHILDCAUSE_CH9' and DataSourceDim eq 'DATASOURCE_NLIS''312831'",
    );
  });

  it.each([
    [{}, ''],
    [{ countryCodes: ['BGD'] }, "SpatialDimType eq 'COUNTRY' and SpatialDim in ('BGD') and "],
    [{ regionCodes: ['SEAR'] }, "SpatialDimType eq 'REGION' and SpatialDim in ('SEAR') and "],
    [
      { incomeGroupCodes: ['WB_LMI'] },
      "SpatialDimType eq 'WORLDBANKINCOMEGROUP' and SpatialDim in ('WB_LMI') and ",
    ],
    [{ spatialType: 'GLOBAL' }, "SpatialDimType eq 'GLOBAL' and "],
    [
      { spatialType: 'WORLDBANKREGION', spatialCodes: ['WB_SSA'] },
      "SpatialDimType eq 'WORLDBANKREGION' and SpatialDim in ('WB_SSA') and ",
    ],
  ])('composes the data-source predicate with spatial filter %j', async (spatial, prefix) => {
    serve([]);

    await newService().queryData(
      { ...baseQueryParams, ...spatial, dataSource: 'DATASOURCE_NLIS_312831' },
      createMockContext(),
    );

    expect(filterOf()).toBe(`${prefix}DataSourceDim eq 'DATASOURCE_NLIS_312831'`);
  });

  it('sends a spatial type alone in the spatial position, ahead of the year and sex clauses', async () => {
    serve([]);

    await newService().queryData(
      { ...baseQueryParams, spatialType: 'GLOBAL', yearFrom: 2021, sex: 'SEX_BTSX' },
      createMockContext(),
    );

    expect(filterOf()).toBe(
      "SpatialDimType eq 'GLOBAL' and (year(TimeDimensionEnd) ge 2021 or (TimeDimensionEnd eq null and TimeDim ge 2021)) and Dim1Type eq 'SEX' and Dim1 eq 'SEX_BTSX'",
    );
  });

  it('narrows a spatial type to its codes and passes both through unvalidated, escaped', async () => {
    serve([]);

    await newService().queryData(
      {
        ...baseQueryParams,
        spatialType: "worldbank'region",
        spatialCodes: ['WB_SSA', "NO'PE"],
      },
      createMockContext(),
    );

    expect(filterOf()).toBe(
      "SpatialDimType eq 'worldbank''region' and SpatialDim in ('WB_SSA','NO''PE')",
    );
  });
});

describe('GhoService — retry classification', () => {
  let http: FetchMockHarness;

  beforeEach(() => {
    http = createFetchMock();
    http.install();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    http.restore();
  });

  it('fails a rejected OData query on the first attempt', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: odataRejection,
    });

    const error = await settle(
      newService().queryData({ ...baseQueryParams, countryCodes: ["J'PN"] }, createMockContext()),
    );

    expect(error).toBeDefined();
    expect(http.calls).toHaveLength(1);
    expect(error?.data?.reason).toBe('invalid_query');
    expect(error?.data?.retryable).toBe(false);
  });

  it('fails a deterministic 400 from getJson on the first attempt', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION`),
      respond: () => new Response('bad request', { status: 400 }),
    });

    const error = await settle(newService().listDimensions(createMockContext()));

    expect(error).toBeDefined();
    expect(http.calls).toHaveLength(1);
  });

  it.each([429, 408])(
    'still retries HTTP %i from getJson — a throttled or timed-out request is not deterministic',
    async (status) => {
      http.route({
        match: (req) => req.url.startsWith(`${BASE}/DIMENSION`),
        respond: () => new Response('slow down', { status }),
      });

      const error = await settle(newService().listDimensions(createMockContext()));

      expect(error).toBeDefined();
      // These are the 4xx codes the fail-fast path must NOT capture: the framework's
      // status mapping sends them to RateLimited and Timeout, both transient. Widening
      // fail-fast across the whole 4xx range would break rate-limit handling while
      // every other test here stayed green.
      expect(http.calls).toHaveLength(4);
    },
  );

  it.each([500, 502, 503])('still retries HTTP %i from getJson four times', async (status) => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION`),
      respond: () => new Response('upstream trouble', { status }),
    });

    const error = await settle(newService().listDimensions(createMockContext()));

    expect(error).toBeDefined();
    expect(http.calls).toHaveLength(4);
  });

  it('does not retry a 404 from queryData — an unknown indicator code is deterministic', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/NOPE?`),
      respond: () => new Response('not found', { status: 404 }),
    });

    const error = await settle(
      newService().queryData({ ...baseQueryParams, indicatorCode: 'NOPE' }, createMockContext()),
    );

    expect(error).toBeDefined();
    expect(error?.data?.reason).toBe('indicator_not_found');
    expect(http.calls).toHaveLength(1);
  });

  /**
   * queryData reads the body before classifying on status, so none of the getJson
   * request-count assertions above pin any of this — these drive queryData itself.
   */
  const queryStatus = (status: number, body = 'upstream trouble') => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: () => new Response(body, { status }),
    });
    return settle(newService().queryData(baseQueryParams, createMockContext()));
  };

  it.each([500, 502, 503])(
    'retries HTTP %i from queryData four times and classifies it by status',
    async (status) => {
      const error = await queryStatus(status);

      expect(http.calls).toHaveLength(4);
      expect(error?.message).toContain(`HTTP ${status}`);
    },
  );

  it('fails a 501 from queryData on the first attempt — the method is absent upstream', async () => {
    const error = await queryStatus(501);

    // 501 classifies as ServiceUnavailable like the rest of the 5xx range, so the
    // in-band data.retryable: false the framework attaches is what keeps it out of
    // the retry loop: re-asking for a method the upstream does not implement returns
    // the same answer every time.
    expect(http.calls).toHaveLength(1);
    expect(error?.data?.retryable).toBe(false);
    expect(error?.message).toContain('HTTP 501');
  });

  // 504 rides here rather than with the 5xx group above: the framework maps it to
  // Timeout, not ServiceUnavailable. Both are transient, so the retry count is the
  // same and only the code a client branches on differs.
  it.each([429, 408, 504])(
    'retries HTTP %i from queryData four times — throttled or timed out is not deterministic',
    async (status) => {
      const error = await queryStatus(status, 'slow down');

      expect(http.calls).toHaveLength(4);
      expect(error?.message).toContain(`HTTP ${status}`);
    },
  );

  it('fails a non-JSON deterministic 400 from queryData on the first attempt', async () => {
    const error = await queryStatus(400, 'bad request');

    // The parse failure used to surface as ServiceUnavailable, which is transient —
    // a deterministic 4xx burned the whole retry budget before failing.
    expect(http.calls).toHaveLength(1);
    expect(error?.message).toContain('HTTP 400');
  });

  it('classifies a non-2xx JSON body carrying no error key', async () => {
    const error = await queryStatus(400, JSON.stringify({ notAnEnvelope: true }));

    // Valid JSON with neither `error` nor `value` reached data.value.map() and threw
    // a TypeError, which withRetry treats as transient because it is not an McpError.
    expect(http.calls).toHaveLength(1);
    expect(error?.message).toContain('HTTP 400');
  });

  it('preserves the upstream OData diagnostic for a malformed $filter', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: odataFilterRejection,
    });

    const error = await settle(
      newService().queryData({ ...baseQueryParams, countryCodes: ["J'PN"] }, createMockContext()),
    );

    // A status check placed before the body is read would replace this with a
    // generic HTTP 400 and lose what GHO actually said was wrong.
    expect(error?.message).toContain('There is an unterminated literal at position 20');
    expect(error?.data?.reason).toBe('invalid_query');
    expect(error?.data?.retryable).toBe(false);
    expect(http.calls).toHaveLength(1);
  });
});

describe('GhoService — client-facing errors carry no encoded query string', () => {
  let http: FetchMockHarness;

  beforeEach(() => {
    http = createFetchMock();
    http.install();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    http.restore();
  });

  it('omits the URL from a rejected-OData-query error', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: odataRejection,
    });

    const error = await settle(newService().queryData(baseQueryParams, createMockContext()));

    expect(error).toBeDefined();
    expect(error?.data?.url).toBeUndefined();
    expect(JSON.stringify(error?.data ?? {})).not.toContain('%24');
    expect(error?.message ?? '').not.toContain(BASE);
  });

  it('omits the URL from a non-2xx getJson error', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION`),
      respond: () => new Response('bad request', { status: 400 }),
    });

    const error = await settle(newService().listDimensions(createMockContext()));

    expect(error).toBeDefined();
    expect(error?.data?.url).toBeUndefined();
    expect(error?.message ?? '').not.toContain(BASE);
  });

  it('omits the URL from a non-2xx queryData error', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/WHOSIS_000001?`),
      respond: () => new Response('bad request', { status: 400 }),
    });

    const error = await settle(newService().queryData(baseQueryParams, createMockContext()));

    expect(error).toBeDefined();
    expect(error?.data?.url).toBeUndefined();
    expect(JSON.stringify(error?.data ?? {})).not.toContain('%24');
    expect(error?.message ?? '').not.toContain(BASE);
  });

  it('omits the URL from a network-failure error', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION`),
      respond: () => {
        throw new TypeError('connection reset');
      },
    });

    const error = await settle(newService().listDimensions(createMockContext()));

    expect(error).toBeDefined();
    expect(error?.data?.url).toBeUndefined();
    expect(error?.message ?? '').not.toContain(BASE);
  });
});

describe('GhoService — shared service contracts', () => {
  let http: FetchMockHarness;
  beforeEach(() => {
    http = createFetchMock();
    http.install();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    http.restore();
    vi.unstubAllGlobals();
  });

  it('ANDs tokens independently across decoded names in memory without upstream $filter', async () => {
    http.route({
      match: () => true,
      respond: () =>
        Response.json({
          '@odata.count': 2,
          value: [
            { IndicatorCode: 'OTHER', IndicatorName: 'R&amp;D adult health' },
            { IndicatorCode: 'RD', IndicatorName: "R&amp;D children's health" },
          ],
        }),
    });
    const result = await newService().listIndicators(
      { query: "  R&D\t children's  ", limit: 2, offset: 0 },
      createMockContext(),
    );
    expect(paramsOf(http).has('$filter')).toBe(false);
    expect(paramsOf(http).get('$orderby')).toBe('IndicatorCode');
    expect(result).toEqual({
      indicators: [{ indicatorCode: 'RD', indicatorName: "R&D children's health" }],
      total: 1,
    });
  });

  it('rejects whitespace-only queries before sending an unfiltered request', async () => {
    http.route({ match: () => true, respond: () => Response.json({ value: [] }) });
    const error = await settle(
      newService().listIndicators({ query: ' \t\n', limit: 2, offset: 0 }, createMockContext()),
    );
    expect(error?.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(http.calls).toHaveLength(0);
  });

  it('decodes names exactly once and preserves invalid and unknown references', async () => {
    http.route({
      match: () => true,
      respond: () =>
        Response.json({
          '@odata.count': 1,
          value: [
            {
              IndicatorCode: 'X',
              IndicatorName:
                '&amp;lt; &#8805; &#xb2; &lt;&gt;&quot;&apos; &#0; &#xD800; &#1114112; &unknown; unchanged',
            },
          ],
        }),
    });
    const result = await newService().listIndicators({ limit: 2, offset: 0 }, createMockContext());
    expect(result.indicators[0]?.indicatorName).toBe(
      '&lt; ≥ ² <>"\' &#0; &#xD800; &#1114112; &unknown; unchanged',
    );
  });

  it.each([0, 1, 8])(
    'falls back only on name total zero and preserves offset %i',
    async (offset) => {
      http.route({
        match: () => true,
        respond: () =>
          Response.json({
            '@odata.count': 1,
            value: [{ IndicatorCode: 'imr', IndicatorName: 'Infant mortality' }],
          }),
      });
      const result = await newService().listIndicators(
        { query: 'imr', limit: 2, offset },
        createMockContext(),
      );
      expect(result).toEqual({
        indicators:
          offset === 0 ? [{ indicatorCode: 'imr', indicatorName: 'Infant mortality' }] : [],
        total: 1,
      });
      expect(http.calls).toHaveLength(1);
    },
  );

  it('does not replace a name match whose requested page is empty', async () => {
    http.route({
      match: () => true,
      respond: () =>
        Response.json({
          '@odata.count': 4,
          value: [
            { IndicatorCode: 'A', IndicatorName: 'IMR estimate 1' },
            { IndicatorCode: 'B', IndicatorName: 'IMR estimate 2' },
            { IndicatorCode: 'C', IndicatorName: 'IMR estimate 3' },
            { IndicatorCode: 'imr', IndicatorName: 'Unrelated infant metric' },
          ],
        }),
    });
    expect(
      await newService().listIndicators({ query: 'imr', limit: 2, offset: 8 }, createMockContext()),
    ).toEqual({ indicators: [], total: 3 });
    expect(http.calls).toHaveLength(1);
  });

  it('selects and normalizes independent Dim3 coordinates and escapes optional filters', async () => {
    http.route({
      match: () => true,
      respond: () =>
        Response.json({
          value: [
            { ...dataRow, Dim3Type: 'CHILDCAUSE' },
            { ...dataRow, Dim3: 'CHILDCAUSE_CH9' },
            dataRow,
          ],
        }),
    });
    const result = await newService().queryData(
      { ...baseQueryParams, dim2Value: "AGE'GROUP", dim3Value: "CHILD'CAUSE" },
      createMockContext(),
    );
    expect(paramsOf(http).get('$filter')).toBe("Dim2 eq 'AGE''GROUP' and Dim3 eq 'CHILD''CAUSE'");
    expect(paramsOf(http).get('$select')?.split(',')).toEqual(
      expect.arrayContaining(['Dim3Type', 'Dim3']),
    );
    expect(result.rows[0]).toHaveProperty('dim3Type', 'CHILDCAUSE');
    expect(result.rows[0]).not.toHaveProperty('dim3');
    expect(result.rows[1]).toHaveProperty('dim3', 'CHILDCAUSE_CH9');
    expect(result.rows[1]).not.toHaveProperty('dim3Type');
    expect(result.rows[2]).not.toHaveProperty('dim3');
    expect(paramsOf(http).get('$orderby')).toBe(DESC_ORDER);
  });

  it.each([404, 403, 503])(
    'checks filtered total-zero dimension metadata and preserves status %i',
    async (status) => {
      http.route({
        match: () => true,
        respond: (request) =>
          request.url.includes('/DimensionValues?')
            ? Response.json({ '@odata.count': 0, value: [] })
            : new Response('metadata failure', { status }),
      });
      const error = await settle(
        newService().listDimensionValues(
          { dimensionCode: 'NOT_REAL', parentCode: 'EUR', limit: 2, offset: 0 },
          createMockContext(),
        ),
      );
      expect(error?.code).toBe(
        status === 404
          ? JsonRpcErrorCode.NotFound
          : status === 403
            ? JsonRpcErrorCode.Forbidden
            : JsonRpcErrorCode.ServiceUnavailable,
      );
      expect(error?.data?.reason).toBe(status === 404 ? 'dimension_not_found' : undefined);
      expect(http.calls).toHaveLength(status === 503 ? 8 : 2);
    },
  );

  it('keeps valid filtered empties after metadata verification', async () => {
    http.route({
      match: () => true,
      respond: (request) =>
        Response.json(
          request.url.includes('/DimensionValues?')
            ? { '@odata.count': 0, value: [] }
            : { Code: 'SEX', Title: 'Sex' },
        ),
    });
    expect(
      await newService().listDimensionValues(
        { dimensionCode: 'SEX', parentCode: 'EUR', limit: 2, offset: 0 },
        createMockContext(),
      ),
    ).toEqual({ values: [], total: 0 });
    expect(http.calls).toHaveLength(2);
  });

  it.each([
    { label: 'unfiltered', parentCode: undefined, codes: undefined, total: 2 },
    { label: 'parent-filtered', parentCode: 'EUR', codes: undefined, total: 2 },
    { label: 'codes-filtered', parentCode: undefined, codes: ['JPN'], total: 2 },
  ])(
    'does not probe dimension existence for $label with positive total $total',
    async ({ parentCode, codes, total }) => {
      http.route({
        match: () => true,
        respond: () => Response.json({ '@odata.count': total, value: [] }),
      });
      expect(
        await newService().listDimensionValues(
          {
            dimensionCode: 'SEX',
            ...(parentCode !== undefined && { parentCode }),
            ...(codes !== undefined && { codes }),
            limit: 2,
            offset: 8,
          },
          createMockContext(),
        ),
      ).toEqual({ values: [], total });
      expect(http.calls).toHaveLength(1);
    },
  );

  it('keeps exact-code misses empty and matches apostrophe codes in memory', async () => {
    http.route({
      match: () => true,
      respond: () =>
        Response.json({
          '@odata.count': 1,
          value: [{ IndicatorCode: "ODD'CODE", IndicatorName: 'Unrelated title' }],
        }),
    });
    const svc = newService();
    expect(
      await svc.listIndicators({ query: "MISSING'CODE", limit: 2, offset: 0 }, createMockContext()),
    ).toEqual({ indicators: [], total: 0 });
    expect(
      await svc.listIndicators({ query: "odd'code", limit: 2, offset: 0 }, createMockContext()),
    ).toEqual({
      indicators: [{ indicatorCode: "ODD'CODE", indicatorName: 'Unrelated title' }],
      total: 1,
    });
    expect(http.calls).toHaveLength(1);
  });

  it('shares resolution across retries but refreshes it on the next request', async () => {
    let lookups = 0;
    let queries = 0;
    http.route({
      match: () => true,
      respond: (request) => {
        if (request.url.includes('/DimensionValues?')) {
          lookups++;
          return Response.json({ '@odata.count': 1, value: [countryValue] });
        }
        queries++;
        return queries === 1
          ? new Response(null, { status: 503 })
          : Response.json({ '@odata.count': 1, value: [dataRow] });
      },
    });
    const service = newService();
    for (let index = 1; index <= 2; index++) {
      expect(
        await settle(
          service.queryData({ ...baseQueryParams, countryCodes: ['Japan'] }, createMockContext()),
        ),
      ).toBeUndefined();
      expect(lookups).toBe(index);
      expect(queries).toBe(index + 1);
    }
  });

  it.each(['missing count', 'duplicate', 'short', 'changed count', 'invalid', 'unavailable'])(
    'discards partial country resolution on %s',
    async (failure) => {
      http.route({
        match: () => true,
        respond: (request) => {
          if (!request.url.includes('/DimensionValues?'))
            return Response.json({ '@odata.count': 1, value: [dataRow] });
          if (new URL(request.url).searchParams.get('$skip') === '0')
            return Response.json({ '@odata.count': 2, value: [countryValue] });
          const second = { Code: 'KEN', Title: 'Kenya' };
          switch (failure) {
            case 'missing count':
              return Response.json({ value: [second] });
            case 'duplicate':
              return Response.json({ '@odata.count': 2, value: [countryValue] });
            case 'short':
              return Response.json({ '@odata.count': 2, value: [] });
            case 'changed count':
              return Response.json({ '@odata.count': 3, value: [second] });
            case 'invalid':
              return Response.json({ '@odata.count': 2, value: [{ Code: 'KEN' }] });
            default:
              return new Response(null, { status: 503 });
          }
        },
      });
      const result = await newService().queryData(
        { ...baseQueryParams, countryCodes: ['JPN', 'Japan'] },
        createMockContext(),
      );
      expect(result).toMatchObject({
        rows: [{ spatialDim: 'JPN' }],
        countries: { codes: ['JPN'], skipped: ['Japan'], status: 'unavailable' },
      });
      expect(http.calls).toHaveLength(3);
      expect(paramsOf(http, 2).get('$filter')).toContain("in ('JPN')");
    },
  );

  it.each([true, false])(
    'preserves the shared country deadline and cancellation (cancel %s)',
    async (cancel) => {
      const caller = new AbortController();
      const urls: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string, options: RequestInit) => {
          urls.push(url);
          const signal = options.signal!;
          return new Promise<Response>((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          );
        }),
      );
      const start = Date.now();
      const pending = newService()
        .queryData(
          { ...baseQueryParams, countryCodes: ['JPN', 'Japan'] },
          createMockContext({ signal: caller.signal }),
        )
        .catch((err: ServiceError) => err);
      await vi.advanceTimersByTimeAsync(0);
      if (cancel) caller.abort();
      await vi.runAllTimersAsync();
      expect(await pending).toMatchObject({
        code: cancel ? JsonRpcErrorCode.RequestCancelled : JsonRpcErrorCode.Timeout,
      });
      expect(urls[0]).toContain('/DIMENSION/COUNTRY/DimensionValues');
      expect(urls).toHaveLength(cancel ? 1 : 2);
      expect(Date.now() - start).toBe(cancel ? 0 : 30_000);
    },
  );

  it('enforces the operation deadline on a stalled catalog search load', async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: unknown, options: RequestInit) => {
        const signal = options.signal!;
        signals.push(signal);
        return new Promise<Response>((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        );
      }),
    );
    const pending = settle(
      newService().listIndicators({ query: 'imr', limit: 1, offset: 0 }, createMockContext()),
    );
    expect((await pending)?.code).toBe(JsonRpcErrorCode.Timeout);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(true);
  });

  it.each(['before', 'headers', 'backoff'])(
    'classifies caller cancellation %s without retries',
    async (phase) => {
      const caller = new AbortController();
      let calls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn((_url: unknown, options: RequestInit) => {
          calls++;
          if (phase === 'backoff')
            return Promise.resolve(new Response('unavailable', { status: 503 }));
          const signal = options.signal!;
          return new Promise<Response>((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          );
        }),
      );
      if (phase === 'before') caller.abort();
      const pending = newService()
        .listDimensions(createMockContext({ signal: caller.signal }))
        .then(
          () => undefined,
          (err: unknown) => err as ServiceError,
        );
      await vi.advanceTimersByTimeAsync(0);
      caller.abort();
      await vi.runAllTimersAsync();
      expect((await pending)?.code).toBe(JsonRpcErrorCode.RequestCancelled);
      expect(calls).toBe(phase === 'before' ? 0 : 1);
    },
  );

  it('does not wait or retry when Retry-After exceeds the remaining deadline', async () => {
    http.route({
      match: () => true,
      respond: async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 15_000));
        return new Response('limited', { status: 429, headers: { 'Retry-After': '20' } });
      },
    });
    const start = Date.now();
    const error = await settle(newService().listDimensions(createMockContext()));
    expect(error?.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(error?.data?.retryAfter).toBe('20');
    expect(Date.now()).toBe(start + 15_000);
    expect(http.calls).toHaveLength(1);
  });

  it('ends the ladder when another backoff cannot fit the remaining operation budget', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls++;
        await new Promise<void>((resolve) => setTimeout(resolve, calls === 1 ? 25_000 : 3_000));
        return new Response('unavailable', { status: 503 });
      }),
    );
    const start = Date.now();
    const error = await settle(newService().listDimensions(createMockContext()));
    expect(error?.code).toBe(JsonRpcErrorCode.Timeout);
    expect(error?.data?.reason).toBe('retry_deadline_exceeded');
    expect(calls).toBe(2);
    expect(Date.now() - start).toBeLessThan(30_000);
  });

  it.each([
    [{}, 0, 'empty', 1],
    [{ countryCodes: [] as string[], dataSource: '' }, 0, 'empty', 1],
    [{ yearFrom: 2999 }, 0, 'empty', 2],
    [{ numericOnly: true }, 2, 'available', 2],
    [{ dataSource: 'NO' }, 1, 'available', 2],
    [{ sex: 'SEX_FMLE' }, 0, 'empty', 2],
  ] as const)(
    'classifies an empty page for %j and unfiltered total %i',
    async (filters, count, availability, calls) => {
      http.route({
        match: () => true,
        respond: (req) =>
          Response.json({
            value: [],
            '@odata.count': new URL(req.url).searchParams.has('$filter') ? 0 : count,
          }),
      });
      const result = await newService().queryData(
        { ...baseQueryParams, ...filters, offset: 12 },
        createMockContext(),
      );
      expect(result).toMatchObject({ availability, totalRows: 0 });
      expect(http.calls).toHaveLength(calls);
      if (calls === 2) {
        expect(Object.fromEntries(paramsOf(http, 1))).toEqual({ $top: '0', $count: 'true' });
        expect(new URL(http.calls[1]!.request.url).pathname).toBe('/api/WHOSIS_000001');
      }
    },
  );

  it.each([undefined, null, -1, 0.5, '0', false, Number.MAX_SAFE_INTEGER + 1])(
    'does not infer availability from count %j',
    async (count) => {
      http.route({
        match: () => true,
        respond: (req) =>
          Response.json({
            value: [],
            '@odata.count': new URL(req.url).searchParams.has('$filter') ? 0 : count,
          }),
      });
      for (const numericOnly of [false, true]) {
        const result = await newService().queryData(
          { ...baseQueryParams, numericOnly },
          createMockContext(),
        );
        expect(result).toMatchObject({ availability: 'unknown' });
      }
      expect(http.calls).toHaveLength(3);
    },
  );

  it.each([
    () => new Response(null, { status: 404 }),
    () => new Response('bad'),
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError('network failure'));
          },
        }),
      ),
    () => Response.json({ '@odata.count': 0, error: {}, value: [] }),
    () => Response.json({ '@odata.count': 0, value: [dataRow] }),
    () => Response.json(null),
  ])('keeps a filtered miss unconfirmed after a failed count %#', async (probe) => {
    http.route({
      match: () => true,
      respond: (req) =>
        new URL(req.url).searchParams.has('$filter')
          ? Response.json({ value: [], '@odata.count': 0 })
          : probe(),
    });
    const result = await newService().queryData(
      { ...baseQueryParams, numericOnly: true },
      createMockContext(),
    );
    expect(result).toMatchObject({ availability: 'unknown' });
    expect(http.calls).toHaveLength(2);
  });

  it('does not probe a filtered past-end page or override rows with a zero count', async () => {
    http.route({
      match: () => true,
      respond: (req) =>
        new URL(req.url).searchParams.get('$skip') === '5'
          ? Response.json({ value: [], '@odata.count': 5 })
          : Response.json({ value: [dataRow], '@odata.count': 0 }),
    });
    const service = newService();
    const page = await service.queryData(
      { ...baseQueryParams, offset: 5, numericOnly: true },
      createMockContext(),
    );
    expect(page).toMatchObject({ totalRows: 5, rows: [] });
    const populated = await service.queryData(
      { ...baseQueryParams, numericOnly: true },
      createMockContext(),
    );
    expect(populated.rows).toHaveLength(1);
    expect(populated.totalRows).toBeUndefined();
    expect(http.calls).toHaveLength(2);
  });

  it.each([
    ['query', 'headers'],
    ['query', 'body'],
    ['metadata', 'headers'],
    ['metadata', 'body'],
  ])(
    'shares one deadline across %s and optional count %s while propagating caller cancellation',
    async (path, phase) => {
      for (const cancel of [false, true]) {
        const caller = new AbortController();
        const ctx = createMockContext({ signal: caller.signal });
        let probes = 0;
        vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
          const request = new URL(url);
          if (request.searchParams.get('$top') !== '0') {
            await new Promise<void>((resolve) => setTimeout(resolve, 20000));
            if (request.pathname.endsWith('/Indicator')) {
              const code = request.searchParams.get('$filter')!.split("'")[1];
              return Response.json({
                '@odata.count': 1,
                value: [{ IndicatorCode: code, IndicatorName: code }],
              });
            }
            return Response.json({ value: [], '@odata.count': 0 });
          }
          probes++;
          const signal = options.signal!;
          if (phase === 'body')
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode('{'));
                  signal.addEventListener('abort', () => controller.error(signal.reason), {
                    once: true,
                  });
                },
              }),
            );
          return new Promise<Response>((_, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          );
        });
        const codes = Array.from({ length: 10 }, (_, i) => `C${i}`);
        const start = Date.now();
        const pending = (
          path === 'metadata'
            ? newService().getIndicatorMetadata(codes, ctx)
            : newService().queryData({ ...baseQueryParams, numericOnly: true }, ctx)
        ).catch((err: unknown) => err);
        await vi.advanceTimersByTimeAsync(20000);
        expect(probes).toBeGreaterThan(0);
        expect(probes).toBeLessThan(10);
        if (cancel) caller.abort();
        await vi.runAllTimersAsync();
        const result = await pending;
        if (cancel) expect(result).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
        else {
          expect(Date.now() - start).toBe(30000);
          expect(result).toMatchObject(
            path === 'metadata'
              ? {
                  indicators: codes.map((indicatorCode) => ({
                    indicatorCode,
                    availability: 'unknown',
                  })),
                }
              : { availability: 'unknown' },
          );
        }
      }
    },
  );

  it('resolves canonical metadata and keeps ordered dimension-only and missing echoes', async () => {
    http.route({
      match: () => true,
      respond: (request) => {
        const url = new URL(request.url);
        const filter = url.searchParams.get('$filter') ?? '';
        if (url.pathname.endsWith('/IndicatorDimension'))
          return Response.json({
            value: filter.includes('raw')
              ? [{ Dimension: 'SEX', DimensionName: 'Sex', IndicatorCode: 'raw' }]
              : [],
          });
        if (url.pathname.endsWith('/Indicator')) {
          const value = filter.includes("'imr'")
            ? [{ IndicatorCode: 'imr', IndicatorName: 'Infant mortality' }]
            : filter.includes('whosis')
              ? [{ IndicatorCode: 'WHOSIS_000001', IndicatorName: 'Life &amp; health' }]
              : [];
          return Response.json({ '@odata.count': value.length, value });
        }
        return Response.json({ value: [] });
      },
    });
    const result = await newService().getIndicatorMetadata(
      ['whosis_000001', 'raw', LONE_SURROGATE, 'imr'],
      createMockContext(),
    );
    expect(result.indicators.map((entry) => entry.indicatorCode)).toEqual([
      'WHOSIS_000001',
      'raw',
      'imr',
    ]);
    expect(result.indicators[0]?.indicatorName).toBe('Life & health');
    expect(result.indicators[0]?.dimensionsNote).toContain('dim3Type');
    expect(result.indicators[1]).toEqual({
      indicatorCode: 'raw',
      indicatorName: 'raw',
      availability: 'unknown',
      dimensions: [{ dimension: 'SEX', dimensionName: 'Sex' }],
    });
    expect(http.calls).toHaveLength(10);
    expect(result.notFound).toEqual(['�']);
  });

  it.each([
    [401, JsonRpcErrorCode.Unauthorized, 1],
    [403, JsonRpcErrorCode.Forbidden, 1],
    [408, JsonRpcErrorCode.Timeout, 4],
    [429, JsonRpcErrorCode.RateLimited, 4],
    [500, JsonRpcErrorCode.ServiceUnavailable, 4],
    [501, JsonRpcErrorCode.ServiceUnavailable, 1],
    [502, JsonRpcErrorCode.ServiceUnavailable, 4],
    [503, JsonRpcErrorCode.ServiceUnavailable, 4],
    [504, JsonRpcErrorCode.Timeout, 4],
  ])('classifies JSON error envelopes by HTTP %i', async (status, code, attempts) => {
    http.route({
      match: () => true,
      respond: () => Response.json({ error: { message: 'upstream unavailable' } }, { status }),
    });
    const error = await settle(newService().queryData(baseQueryParams, createMockContext()));
    expect(error?.code).toBe(code);
    expect(error?.data?.reason).not.toBe('invalid_query');
    expect(error?.data?.url).toBeUndefined();
    expect(http.calls).toHaveLength(attempts);
  });

  it.each(['query', 'catalog', 'bad-query'])(
    'bounds stalled %s bodies and preserves caller cancellation',
    async (path) => {
      for (const cancel of [false, true]) {
        let suppliedSignal: AbortSignal | undefined;
        let bodyRead = false;
        let calls = 0;
        vi.stubGlobal(
          'fetch',
          vi.fn(async (_url: unknown, options: RequestInit) => {
            calls++;
            suppliedSignal = options.signal!;
            return new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode('{'));
                  suppliedSignal!.addEventListener(
                    'abort',
                    () => controller.error(suppliedSignal!.reason),
                    { once: true },
                  );
                },
                pull() {
                  bodyRead = true;
                },
              }),
              { status: path === 'bad-query' ? 400 : 200 },
            );
          }),
        );
        const caller = new AbortController();
        const ctx = createMockContext({ signal: caller.signal });
        let settled = false;
        const pending = (
          path === 'catalog'
            ? newService().listDimensions(ctx)
            : newService().queryData(baseQueryParams, ctx)
        )
          .then(
            () => undefined,
            (err: unknown) => err as ServiceError,
          )
          .then((error) => {
            settled = true;
            return error;
          });
        await vi.advanceTimersByTimeAsync(0);
        expect(bodyRead).toBe(true);
        if (cancel) caller.abort();
        await vi.advanceTimersByTimeAsync(30_001);
        expect(suppliedSignal?.aborted).toBe(true);
        expect(settled).toBe(true);
        expect((await pending)?.code).toBe(
          cancel ? JsonRpcErrorCode.RequestCancelled : JsonRpcErrorCode.Timeout,
        );
        expect(calls).toBe(1);
      }
    },
  );
});

describe('indicator-name decoder timing', () => {
  /** Validate each step before allowing the next, larger input. */
  const withinBounds = (samples: number[]) => {
    for (let index = 1; index < samples.length; index++)
      expect(samples[index]! / samples[index - 1]!).toBeLessThan(16);
    expect(samples.at(-1)! / samples[0]!).toBeLessThan(256);
    expect(Math.max(...samples)).toBeLessThan(1_000_000);
  };

  it('rejects a failing control before trusting the timing harness', () => {
    expect(() => withinBounds([1, 8, 64, 512, 4096, 32768, 262144])).toThrow();
  });

  it.each([
    '&',
    '&#',
    '&#x',
    '&amp',
    '&amp;',
    '&#999999',
    '\n&amp',
    '&amp\n',
    ' &#xD800;',
    'numeric',
  ])('scales across 64x input for %j', (prefix) => {
    const samples: number[] = [];
    for (let size = 5_000; size <= 320_000; size *= 2) {
      const input = `${
        prefix === 'numeric'
          ? `&#${'9'.repeat(size)};`
          : prefix.repeat(Math.ceil(size / prefix.length)).slice(0, size)
      }\n`;
      for (let warm = 0; warm < 2; warm++) decodeIndicatorName(input);
      const runs: number[] = [];
      for (let round = 0; round < 3; round++) {
        const before = process.threadCpuUsage();
        for (let repeat = 0; repeat < 3; repeat++) decodeIndicatorName(input);
        const cpu = process.threadCpuUsage(before);
        runs.push(cpu.user + cpu.system);
      }
      samples.push(Math.min(...runs));
      withinBounds(samples);
    }
  });

  it.each(['word', ' \t', '\nword ', 'word\n'])(
    'scales tokenization across 64x input for %j',
    async (prefix) => {
      const samples: number[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json({
            '@odata.count': 1,
            value: [{ IndicatorCode: 'X', IndicatorName: 'word' }],
          }),
        ),
      );
      try {
        const svc = newService();
        const ctx = createMockContext();
        for (let size = 5_000; size <= 320_000; size *= 2) {
          const query = `${prefix.repeat(Math.ceil(size / prefix.length)).slice(0, size)}\n`;
          const run = () =>
            svc.listIndicators({ query, limit: 1, offset: 0 }, ctx).catch((error: ServiceError) => {
              if (error.code !== JsonRpcErrorCode.ValidationError) throw error;
            });
          await run();
          const runs: number[] = [];
          for (let round = 0; round < 3; round++) {
            const before = process.threadCpuUsage();
            await run();
            const cpu = process.threadCpuUsage(before);
            runs.push(cpu.user + cpu.system);
          }
          samples.push(Math.min(...runs));
          withinBounds(samples);
        }
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
});

describe('GhoService — malformed path identifiers (#18)', () => {
  let http: FetchMockHarness;

  beforeEach(() => {
    http = createFetchMock();
    http.install();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    http.restore();
  });

  /**
   * Settles a call expected to fail without entering the retry budget: flushes the
   * pending microtasks, then asserts no backoff sleep was scheduled. A retried failure
   * parks one here and settles roughly six seconds later.
   */
  const settleWithoutBackoff = async (promise: Promise<unknown>): Promise<ServiceError> => {
    const caught = promise.then(
      () => undefined,
      (error: unknown) => error as ServiceError,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    const error = await caught;
    expect(error).toBeDefined();
    return error as ServiceError;
  };

  const hintOf = (error: ServiceError): string | undefined =>
    (error.data?.recovery as { hint?: string } | undefined)?.hint;

  it.each([
    ['a lone high surrogate', LONE_SURROGATE],
    ['a lone low surrogate', '\uDFFF'],
    ['a lone surrogate inside an otherwise valid code', `WHOSIS${LONE_SURROGATE}000001`],
  ])('queryData fails on %s in one attempt', async (_name, indicatorCode) => {
    const error = await settleWithoutBackoff(
      newService().queryData({ ...baseQueryParams, indicatorCode }, createMockContext()),
    );

    expect(http.calls).toHaveLength(0);
    expect(error.data?.reason).toBe('malformed_identifier');
    expect(error.data?.field).toBe('indicatorCode');
    expect(hintOf(error)).toContain('indicatorCode');
    // withRetry stamps this only when it exhausts the budget.
    expect(error.data?.retryAttempts).toBeUndefined();
    expect(error.message ?? '').not.toMatch(/failed after \d+ attempts/);
  });

  it.each([
    ['a lone high surrogate', LONE_SURROGATE],
    ['a lone low surrogate', '\uDFFF'],
    ['a lone surrogate inside an otherwise valid code', `COUNTRY${LONE_SURROGATE}`],
  ])('listDimensionValues fails on %s in one attempt', async (_name, dimensionCode) => {
    const error = await settleWithoutBackoff(
      newService().listDimensionValues(
        { dimensionCode, limit: 100, offset: 0 },
        createMockContext(),
      ),
    );

    expect(http.calls).toHaveLength(0);
    expect(error.data?.reason).toBe('malformed_identifier');
    expect(error.data?.field).toBe('dimensionCode');
    expect(hintOf(error)).toContain('dimensionCode');
    expect(error.data?.retryAttempts).toBeUndefined();
    expect(error.message ?? '').not.toMatch(/failed after \d+ attempts/);
  });

  it('does not echo the rejected identifier or the upstream base URL', async () => {
    const error = await settleWithoutBackoff(
      newService().queryData(
        { ...baseQueryParams, indicatorCode: LONE_SURROGATE },
        createMockContext(),
      ),
    );

    const serialized = JSON.stringify({ message: error.message, data: error.data });
    expect(serialized).not.toContain('\\ud800');
    expect(serialized).not.toContain(BASE);
  });
});

describe('GhoService — listDimensionValues (#51, #53, #60)', () => {
  let http: FetchMockHarness;

  beforeEach(() => {
    http = createFetchMock();
    http.install();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    http.restore();
  });

  it('probes GET /DIMENSION/{code} on unfiltered total === 0 and returns empty page for COUNTY (#51)', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION/COUNTY/DimensionValues`),
      respond: () => Response.json({ '@odata.count': 0, value: [] }),
    });
    http.route({
      match: `${BASE}/DIMENSION/COUNTY`,
      respond: () => Response.json({ Code: 'COUNTY', Title: 'County' }),
    });

    const result = await newService().listDimensionValues(
      { dimensionCode: 'COUNTY', limit: 100, offset: 0 },
      createMockContext(),
    );

    expect(result).toEqual({ values: [], total: 0 });
    expect(http.calls).toHaveLength(2);
    expect(http.calls[1]!.request.url).toBe(`${BASE}/DIMENSION/COUNTY`);
  });

  it('maps HTTP 404 metadata probe on unfiltered total === 0 to dimension_not_found with who_list_dimensions guidance (#51)', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION/NOT_REAL/DimensionValues`),
      respond: () => Response.json({ '@odata.count': 0, value: [] }),
    });
    http.route({
      match: `${BASE}/DIMENSION/NOT_REAL`,
      respond: () =>
        Response.json({ value: 'The request resource is not found.' }, { status: 404 }),
    });

    const error = await settle(
      newService().listDimensionValues(
        { dimensionCode: 'NOT_REAL', limit: 100, offset: 0 },
        createMockContext(),
      ),
    );

    expect(error?.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error?.data?.reason).toBe('dimension_not_found');
    expect(error?.message).toContain('who_list_dimensions');
    expect((error?.data?.recovery as { hint?: string } | undefined)?.hint).toContain(
      'who_list_dimensions',
    );
    expect(http.calls).toHaveLength(2);
  });

  it.each([
    ['omitted', undefined],
    ['negative', -1],
    ['fractional', 1.5],
    ['string', '5'],
    ['null', null],
  ])('fails with ServiceUnavailable when @odata.count is %s (#51)', async (_kind, rawCount) => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION/SEX/DimensionValues`),
      respond: () =>
        Response.json(
          rawCount === undefined
            ? { value: [countryValue] }
            : { '@odata.count': rawCount, value: [countryValue] },
        ),
    });

    const error = await settle(
      newService().listDimensionValues(
        { dimensionCode: 'SEX', limit: 100, offset: 0 },
        createMockContext(),
      ),
    );

    expect(error?.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(http.calls).toHaveLength(1);
  });

  it('fails fast with ServiceUnavailable when dimension response value is not an array (#51)', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION/SEX/DimensionValues`),
      respond: () => Response.json({ '@odata.count': 1, value: null }),
    });

    const error = await settle(
      newService().listDimensionValues(
        { dimensionCode: 'SEX', limit: 100, offset: 0 },
        createMockContext(),
      ),
    );

    expect(error?.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(http.calls).toHaveLength(1);
  });

  it('decodes HTML entities once in Title and ParentTitle while leaving codes and unknown entities untouched (#53)', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION/GHO/DimensionValues`),
      respond: () =>
        Response.json({
          '@odata.count': 4,
          value: [
            {
              Code: 'GB_XPD_RSDV',
              Title: 'Research and development (R&amp;D) expenditure as a proportion of GDP',
              ParentCode: 'P&amp;1',
              ParentTitle: 'Parent &amp; Region &#xb2;',
              ParentDimension: 'DIM&amp;1',
            },
            {
              Code: 'NCD_BMI_MEANC',
              Title: 'Mean BMI (kg/m&#xb2;) (crude estimate)',
            },
            {
              Code: 'WHOSIS_000010',
              Title: 'Adults aged &#8805; 20 years who are obese (%)',
            },
            {
              Code: 'EDGE&amp;CODE',
              Title: 'Once &amp;lt; &lt;b&gt; &nbsp; &#0; &#xD800;',
            },
          ],
        }),
    });

    const result = await newService().listDimensionValues(
      { dimensionCode: 'GHO', limit: 100, offset: 0 },
      createMockContext(),
    );

    expect(result.values).toEqual([
      {
        code: 'GB_XPD_RSDV',
        label: 'Research and development (R&D) expenditure as a proportion of GDP',
        parentCode: 'P&amp;1',
        parentLabel: 'Parent & Region ²',
        parentDimension: 'DIM&amp;1',
      },
      {
        code: 'NCD_BMI_MEANC',
        label: 'Mean BMI (kg/m²) (crude estimate)',
      },
      {
        code: 'WHOSIS_000010',
        label: 'Adults aged ≥ 20 years who are obese (%)',
      },
      {
        code: 'EDGE&amp;CODE',
        label: 'Once &lt; <b> &nbsp; &#0; &#xD800;',
      },
    ]);
  });

  it('builds Code in (...) and Code eq filters for quotes/backslashes, parenthesizing compound or with ParentCode (#60)', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION/COUNTRY/DimensionValues`),
      respond: () => Response.json({ '@odata.count': 1, value: [countryValue] }),
    });

    await newService().listDimensionValues(
      {
        dimensionCode: 'COUNTRY',
        limit: 100,
        offset: 0,
        codes: ['DATASOURCE_NLIS_312831', 'DATASOURCE_NLIS_311568'],
      },
      createMockContext(),
    );
    expect(paramsOf(http, 0).get('$filter')).toBe(
      "Code in ('DATASOURCE_NLIS_312831','DATASOURCE_NLIS_311568')",
    );

    await newService().listDimensionValues(
      {
        dimensionCode: 'COUNTRY',
        limit: 100,
        offset: 0,
        parentCode: 'EUR',
        codes: ['JPN', "O'Brien", 'A\\B', 'DEU'],
      },
      createMockContext(),
    );
    expect(paramsOf(http, 1).get('$filter')).toBe(
      "ParentCode eq 'EUR' and (Code in ('JPN','DEU') or Code eq 'O''Brien' or Code eq 'A\\B')",
    );

    await newService().listDimensionValues(
      {
        dimensionCode: 'COUNTRY',
        limit: 100,
        offset: 0,
        parentCode: 'EUR',
        codes: ["O'Brien"],
      },
      createMockContext(),
    );
    expect(paramsOf(http, 2).get('$filter')).toBe("ParentCode eq 'EUR' and Code eq 'O''Brien'");
  });

  it.each([
    ['unfiltered', {}],
    ['codes-filtered', { codes: ['MISSING'] }],
  ])(
    'propagates non-404 metadata failures on %s total === 0 without mapping to dimension_not_found (#51, #60)',
    async (_label, extra) => {
      for (const [status, expectedCode, expectedCalls] of [
        [403, JsonRpcErrorCode.Forbidden, 2],
        [503, JsonRpcErrorCode.ServiceUnavailable, 8],
      ] as const) {
        http.reset();
        http.route({
          match: () => true,
          respond: (request) =>
            request.url.includes('/DimensionValues?')
              ? Response.json({ '@odata.count': 0, value: [] })
              : new Response('metadata failure', { status }),
        });
        const error = await settle(
          newService().listDimensionValues(
            { dimensionCode: 'COUNTY', limit: 10, offset: 0, ...extra },
            createMockContext(),
          ),
        );
        expect(error?.code).toBe(expectedCode);
        expect(error?.data?.reason).toBeUndefined();
        expect(http.calls).toHaveLength(expectedCalls);
      }

      http.reset();
      http.route({
        match: () => true,
        respond: (request) =>
          request.url.includes('/DimensionValues?')
            ? Response.json({ '@odata.count': 0, value: [] })
            : new Response('<!DOCTYPE html><html><body>Rate limited</body></html>', {
                status: 200,
              }),
      });
      const htmlError = await settle(
        newService().listDimensionValues(
          { dimensionCode: 'COUNTY', limit: 10, offset: 0, ...extra },
          createMockContext(),
        ),
      );
      expect(htmlError?.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(htmlError?.data?.reason).toBeUndefined();
    },
  );

  it('probes GET /DIMENSION/{code} on codes total === 0 and separates valid empty from 404 (#51, #60)', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION/DATASOURCE/DimensionValues`),
      respond: () => Response.json({ '@odata.count': 0, value: [] }),
    });
    http.route({
      match: `${BASE}/DIMENSION/DATASOURCE`,
      respond: () => Response.json({ Code: 'DATASOURCE', Title: 'Data source' }),
    });
    const ok = await newService().listDimensionValues(
      { dimensionCode: 'DATASOURCE', limit: 100, offset: 0, codes: ['NO_SUCH_CODE'] },
      createMockContext(),
    );
    expect(ok).toEqual({ values: [], total: 0 });
    expect(http.calls).toHaveLength(2);

    http.reset();
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION/NOT_REAL/DimensionValues`),
      respond: () => Response.json({ '@odata.count': 0, value: [] }),
    });
    http.route({
      match: `${BASE}/DIMENSION/NOT_REAL`,
      respond: () => new Response('Not Found', { status: 404 }),
    });
    const err = await settle(
      newService().listDimensionValues(
        { dimensionCode: 'NOT_REAL', limit: 100, offset: 0, codes: ['A'] },
        createMockContext(),
      ),
    );
    expect(err?.code).toBe(JsonRpcErrorCode.NotFound);
    expect(err?.data?.reason).toBe('dimension_not_found');
    expect(http.calls).toHaveLength(2);
  });

  it('compacts %2C to literal commas above 2048 bytes and maps oversized 404 to query_too_long (#60)', async () => {
    // 25 codes of 71 chars each: URLSearchParams query is ~2,095 bytes (> 2,048),
    // and replacing 24 `%2C` sequences with `,` saves 48 bytes → ~2,047 bytes (<= 2,048).
    const compactableCodes = Array.from(
      { length: 25 },
      (_, i) => `C_${String(i).padStart(2, '0')}_${'X'.repeat(66)}`,
    );
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION/DATASOURCE/DimensionValues`),
      respond: (req) => {
        const rawQuery = new URL(req.url).search.slice(1);
        return rawQuery.length > 2048
          ? new Response('Not Found', { status: 404 })
          : Response.json({ '@odata.count': 1, value: [countryValue] });
      },
    });

    const ok = await newService().listDimensionValues(
      { dimensionCode: 'DATASOURCE', limit: 100, offset: 0, codes: compactableCodes },
      createMockContext(),
    );
    expect(ok.total).toBe(1);
    const compactedQuery = new URL(http.calls[0]!.request.url).search.slice(1);
    expect(compactedQuery).not.toContain('%2C');
    expect(compactedQuery.length).toBeLessThanOrEqual(2048);

    const tooLongCodes = Array.from(
      { length: 25 },
      (_, i) => `L_${String(i).padStart(2, '0')}_${'X'.repeat(90)}`,
    );
    const error = await settle(
      newService().listDimensionValues(
        { dimensionCode: 'DATASOURCE', limit: 100, offset: 0, codes: tooLongCodes },
        createMockContext(),
      ),
    );
    expect(error?.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error?.data?.reason).toBe('query_too_long');
    expect(http.calls).toHaveLength(2);

    // A short query returning HTTP 404 is not misclassified as query_too_long.
    http.reset();
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/DIMENSION/DATASOURCE/DimensionValues`),
      respond: () => new Response('Not Found', { status: 404 }),
    });
    const short404 = await settle(
      newService().listDimensionValues(
        { dimensionCode: 'DATASOURCE', limit: 100, offset: 0, codes: ['A'] },
        createMockContext(),
      ),
    );
    expect(short404?.code).toBe(JsonRpcErrorCode.NotFound);
    expect(short404?.data?.reason).toBeUndefined();
  });
});

describe('GhoService — indicator catalog search & @odata.count (#54)', () => {
  let http: FetchMockHarness;

  const SAMPLE_CATALOG = [
    {
      IndicatorCode: 'GB_XPD_RSDV',
      IndicatorName: 'Research and development (R&amp;D) expenditure as a proportion of GDP',
    },
    {
      IndicatorCode: 'NCDMORT3070',
      IndicatorName:
        'Probability (%) of dying between age 30 and exact age 70 from any of cardiovascular disease, cancer, diabetes, or chronic respiratory disease',
    },
    {
      IndicatorCode: 'NCD_BMI_18C',
      IndicatorName: 'Prevalence of underweight among adults, BMI < 18.5 (kg/m2) (crude estimate)',
    },
    {
      IndicatorCode: 'NCD_BMI_25C',
      IndicatorName: 'Prevalence of overweight among adults, BMI &ge; 25 (kg/m2) (crude estimate)',
    },
    {
      IndicatorCode: 'NCD_BMI_30C',
      IndicatorName: 'Prevalence of obesity among adults, BMI &ge; 30 (kg/m2) (crude estimate)',
    },
    {
      IndicatorCode: 'NCD_BMI_MEANC',
      IndicatorName: 'Mean BMI (kg/m&#xb2;) (crude estimate)',
    },
    {
      IndicatorCode: 'WHS4_100',
      IndicatorName:
        'Diphtheria tetanus toxoid and pertussis third-dose\u00A0 (DTP3) immunization coverage among 1-year-olds (%) (WUENIC)',
    },
    {
      IndicatorCode: 'WHS9_95',
      IndicatorName: 'Total fertility rate (per woman) &amp; more',
    },
    {
      IndicatorCode: 'WHOSIS_000010',
      IndicatorName: 'Adults aged &#8805; 20 years who are obese (%)',
    },
    {
      IndicatorCode: 'WHOSIS_000012',
      IndicatorName: 'Adults aged &#8805; 20 years who are overweight (%)',
    },
    {
      IndicatorCode: 'dptv',
      IndicatorName: 'DTP3 immunization coverage among one-year-olds (%)',
    },
  ];

  const serveCatalog = (rows = SAMPLE_CATALOG, extra: Record<string, unknown> = {}) => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/Indicator?`),
      respond: () => Response.json({ '@odata.count': rows.length, value: rows, ...extra }),
    });
  };

  const catchError = (promise: Promise<unknown>): Promise<ServiceError | undefined> =>
    promise.then(
      () => undefined,
      (err: unknown) => err as ServiceError,
    );

  const stubPendingFetch = () => {
    const state = {
      calls: 0,
      signal: undefined as AbortSignal | undefined,
      resolve: undefined as ((res: Response) => void) | undefined,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, options: RequestInit) => {
        state.calls++;
        const signal = options.signal!;
        state.signal = signal;
        return new Promise<Response>((resolve, reject) => {
          state.resolve = resolve;
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }),
    );
    return state;
  };

  beforeEach(() => {
    http = createFetchMock();
    http.install();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    http.restore();
    vi.unstubAllGlobals();
  });

  it('characterizes listIndicators without query and with indicatorCode keeping upstream paging requests', async () => {
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/Indicator?`),
      respond: () =>
        Response.json({
          '@odata.count': 3099,
          value: [{ IndicatorCode: 'A', IndicatorName: 'R&amp;D indicator' }],
        }),
    });
    const svc = newService();
    const listed = await svc.listIndicators({ limit: 50, offset: 100 }, createMockContext());
    expect(listed).toEqual({
      indicators: [{ indicatorCode: 'A', indicatorName: 'R&D indicator' }],
      total: 3099,
    });
    expect(paramsOf(http, 0).get('$top')).toBe('50');
    expect(paramsOf(http, 0).get('$skip')).toBe('100');
    expect(paramsOf(http, 0).get('$orderby')).toBe('IndicatorCode');
    expect(paramsOf(http, 0).get('$count')).toBe('true');
    expect(paramsOf(http, 0).has('$filter')).toBe(false);

    const byCode = await svc.listIndicators(
      { indicatorCode: 'A', limit: 1, offset: 0 },
      createMockContext(),
    );
    expect(byCode.total).toBe(3099);
    expect(paramsOf(http, 1).get('$filter')).toBe("IndicatorCode eq 'A'");
    expect(http.calls).toHaveLength(2);
  });

  it.each([
    ['omitted', undefined],
    ['negative', -1],
    ['fractional', 1.5],
    ['string', '1'],
    ['null', null],
  ])(
    'fails with ServiceUnavailable when @odata.count is %s on list and indicatorCode paths (#54)',
    async (_kind, rawCount) => {
      http.route({
        match: (req) => req.url.startsWith(`${BASE}/Indicator?`),
        respond: () =>
          Response.json(
            rawCount === undefined
              ? { value: [{ IndicatorCode: 'A', IndicatorName: 'Alpha' }] }
              : {
                  '@odata.count': rawCount,
                  value: [{ IndicatorCode: 'A', IndicatorName: 'Alpha' }],
                },
          ),
      });

      const listErr = await settle(
        newService().listIndicators({ limit: 10, offset: 0 }, createMockContext()),
      );
      expect(listErr?.code).toBe(JsonRpcErrorCode.ServiceUnavailable);

      const codeErr = await settle(
        newService().listIndicators(
          { indicatorCode: 'A', limit: 1, offset: 0 },
          createMockContext(),
        ),
      );
      expect(codeErr?.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    },
  );

  it.each(['   \t\n ', '&#32;', '&#160;', '&#x9;', '&#32; &#xA0;\t'])(
    'rejects post-decode empty query %j with ValidationError and zero upstream calls (#54)',
    async (query) => {
      serveCatalog();
      const err = await settle(
        newService().listIndicators({ query, limit: 20, offset: 0 }, createMockContext()),
      );
      expect(err?.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(http.calls).toHaveLength(0);
    },
  );

  it('searches decoded NFKC catalog in memory, matches >20-word and entity queries, and preserves order (#54)', async () => {
    serveCatalog();
    const svc = newService();

    const bmiFull = await svc.listIndicators(
      { query: 'Mean BMI (kg/m²) (crude estimate)', limit: 20, offset: 0 },
      createMockContext(),
    );
    expect(bmiFull).toEqual({
      indicators: [
        { indicatorCode: 'NCD_BMI_MEANC', indicatorName: 'Mean BMI (kg/m²) (crude estimate)' },
      ],
      total: 1,
    });
    expect(http.calls).toHaveLength(1);
    const params = paramsOf(http, 0);
    expect(params.get('$count')).toBe('true');
    expect(params.get('$orderby')).toBe('IndicatorCode');
    expect(params.has('$top')).toBe(false);
    expect(params.has('$skip')).toBe(false);
    expect(params.has('$filter')).toBe(false);

    // Warm cache: all subsequent searches issue 0 upstream calls.
    const bmiCrude = await svc.listIndicators(
      { query: 'BMI kg/m² crude', limit: 20, offset: 0 },
      createMockContext(),
    );
    expect(bmiCrude.indicators.map((i) => i.indicatorCode)).toEqual([
      'NCD_BMI_18C',
      'NCD_BMI_25C',
      'NCD_BMI_30C',
      'NCD_BMI_MEANC',
    ]);
    expect(bmiCrude.total).toBe(4);

    const obese = await svc.listIndicators(
      { query: 'Adults aged ≥ 20 years who are obese (%)', limit: 20, offset: 0 },
      createMockContext(),
    );
    expect(obese.indicators.map((i) => i.indicatorCode)).toEqual(['WHOSIS_000010']);

    const entityDigits = await svc.listIndicators(
      { query: '8805', limit: 20, offset: 0 },
      createMockContext(),
    );
    expect(entityDigits).toEqual({ indicators: [], total: 0 });

    const longTitle =
      'Probability (%) of dying between age 30 and exact age 70 from any of cardiovascular disease, cancer, diabetes, or chronic respiratory disease';
    const reversedLong = longTitle.split(/\s+/).reverse().join(' ');
    expect(
      (await svc.listIndicators({ query: longTitle, limit: 20, offset: 0 }, createMockContext()))
        .indicators,
    ).toEqual([
      {
        indicatorCode: 'NCDMORT3070',
        indicatorName: longTitle,
      },
    ]);
    expect(
      (
        await svc.listIndicators({ query: reversedLong, limit: 20, offset: 0 }, createMockContext())
      ).indicators.map((i) => i.indicatorCode),
    ).toEqual(['NCDMORT3070']);

    const sup2 = await svc.listIndicators(
      { query: 'kg/m²', limit: 20, offset: 0 },
      createMockContext(),
    );
    const ascii2 = await svc.listIndicators(
      { query: 'kg/m2', limit: 20, offset: 0 },
      createMockContext(),
    );
    expect(sup2).toEqual(ascii2);
    expect(sup2.total).toBe(4);

    const rdLit = await svc.listIndicators(
      { query: 'R&D', limit: 20, offset: 0 },
      createMockContext(),
    );
    const rdEnt = await svc.listIndicators(
      { query: 'R&amp;D', limit: 20, offset: 0 },
      createMockContext(),
    );
    expect(rdLit).toEqual(rdEnt);
    expect(rdLit.indicators.map((i) => i.indicatorCode)).toEqual(['GB_XPD_RSDV']);

    // NBSP in upstream name matches normal space query via NFKC.
    const nbspMatch = await svc.listIndicators(
      { query: 'third-dose (DTP3)', limit: 20, offset: 0 },
      createMockContext(),
    );
    expect(nbspMatch.indicators.map((i) => i.indicatorCode)).toEqual(['WHS4_100']);

    // Non-goal: accented query does NOT fold to ASCII.
    const accented = await svc.listIndicators(
      { query: 'diabètes', limit: 20, offset: 0 },
      createMockContext(),
    );
    expect(accented).toEqual({ indicators: [], total: 0 });

    // Exact-code fallback (case-insensitive trim) preserves canonical code and decoded name.
    const exactCode = await svc.listIndicators(
      { query: '  whs9_95  ', limit: 20, offset: 0 },
      createMockContext(),
    );
    expect(exactCode).toEqual({
      indicators: [
        { indicatorCode: 'WHS9_95', indicatorName: 'Total fertility rate (per woman) & more' },
      ],
      total: 1,
    });
    // Past-end offset on exact-code fallback preserves total 1.
    const exactPastEnd = await svc.listIndicators(
      { query: 'whs9_95', limit: 20, offset: 1 },
      createMockContext(),
    );
    expect(exactPastEnd).toEqual({ indicators: [], total: 1 });

    // Still only ONE upstream request for all searches combined!
    expect(http.calls).toHaveLength(1);
  });

  it('expires the catalog cache after 1 hour and protects cached entries from caller mutation (#54)', async () => {
    serveCatalog();
    const svc = newService();

    const first = await svc.listIndicators(
      { query: 'DTP3', limit: 20, offset: 0 },
      createMockContext(),
    );
    expect(first.indicators).toHaveLength(2);
    expect(http.calls).toHaveLength(1);

    // Mutate returned array and item; cached copy must remain intact.
    first.indicators[0]!.indicatorName = 'MUTATED';
    first.indicators.push({ indicatorCode: 'FAKE', indicatorName: 'FAKE' });

    await vi.advanceTimersByTimeAsync(3_599_999);
    const warm = await svc.listIndicators(
      { query: 'DTP3', limit: 20, offset: 0 },
      createMockContext(),
    );
    expect(http.calls).toHaveLength(1);
    expect(warm.indicators).toHaveLength(2);
    expect(warm.indicators[0]!.indicatorName).not.toBe('MUTATED');

    // Cross the 1-hour boundary: must reload.
    await vi.advanceTimersByTimeAsync(1);
    const reloaded = await svc.listIndicators(
      { query: 'DTP3', limit: 20, offset: 0 },
      createMockContext(),
    );
    expect(http.calls).toHaveLength(2);
    expect(reloaded.indicators).toHaveLength(2);
  });

  it.each([
    [
      'nextLink present',
      () =>
        Response.json({
          '@odata.count': 1,
          '@odata.nextLink': `${BASE}/Indicator?$skip=1`,
          value: [SAMPLE_CATALOG[0]],
        }),
    ],
    ['missing @odata.count', () => Response.json({ value: [SAMPLE_CATALOG[0]] })],
    ['length mismatch', () => Response.json({ '@odata.count': 2, value: [SAMPLE_CATALOG[0]] })],
  ])(
    'fails uncached on incomplete full-catalog load (%s) and reloads on next search (#54)',
    async (_label, badResponse) => {
      let fail = true;
      http.route({
        match: (req) => req.url.startsWith(`${BASE}/Indicator?`),
        respond: () =>
          fail
            ? badResponse()
            : Response.json({ '@odata.count': SAMPLE_CATALOG.length, value: SAMPLE_CATALOG }),
      });
      const svc = newService();
      const err = await settle(
        svc.listIndicators({ query: 'DTP3', limit: 20, offset: 0 }, createMockContext()),
      );
      expect(err?.code).toBe(JsonRpcErrorCode.ServiceUnavailable);

      fail = false;
      const callsBefore = http.calls.length;
      const ok = await svc.listIndicators(
        { query: 'DTP3', limit: 20, offset: 0 },
        createMockContext(),
      );
      expect(ok.total).toBe(2);
      expect(http.calls.length).toBe(callsBefore + 1);
    },
  );

  it('deduplicates concurrent cold loads and isolates single-caller cancellation from remaining waiters (#54)', async () => {
    const pending = stubPendingFetch();

    const svc = newService();
    const callerA = new AbortController();
    const callerB = new AbortController();

    const pA = catchError(
      svc.listIndicators(
        { query: 'DTP3', limit: 20, offset: 0 },
        createMockContext({ signal: callerA.signal }),
      ),
    );
    const pB = svc.listIndicators(
      { query: 'R&D', limit: 20, offset: 0 },
      createMockContext({ signal: callerB.signal }),
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(pending.calls).toBe(1);

    // Cancel caller A: rejects A immediately with RequestCancelled without aborting upstream or B.
    callerA.abort();
    expect((await pA)?.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(pending.signal!.aborted).toBe(false);

    // Resolve upstream: caller B succeeds cleanly.
    pending.resolve!(
      Response.json({ '@odata.count': SAMPLE_CATALOG.length, value: SAMPLE_CATALOG }),
    );
    const resB = await pB;
    expect(resB.indicators.map((i) => i.indicatorCode)).toEqual(['GB_XPD_RSDV']);
    expect(pending.calls).toBe(1);
  });

  it('aborts upstream immediately when the sole active waiter cancels and allows a fresh reload (#54)', async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, options: RequestInit) => {
        const signal = options.signal!;
        signals.push(signal);
        if (signals.length === 1) {
          return new Promise<Response>((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          );
        }
        return Promise.resolve(
          Response.json({ '@odata.count': SAMPLE_CATALOG.length, value: SAMPLE_CATALOG }),
        );
      }),
    );

    const svc = newService();
    const caller = new AbortController();
    const pending = catchError(
      svc.listIndicators(
        { query: 'DTP3', limit: 20, offset: 0 },
        createMockContext({ signal: caller.signal }),
      ),
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);

    caller.abort();
    expect((await pending)?.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(signals[0]!.aborted).toBe(true);

    // Subsequent caller starts a fresh load and succeeds.
    const next = await svc.listIndicators(
      { query: 'DTP3', limit: 20, offset: 0 },
      createMockContext(),
    );
    expect(signals).toHaveLength(2);
    expect(next.total).toBe(2);
  });

  it('enforces per-caller deadlines without letting an earlier timeout fail a later waiter (#54)', async () => {
    const pending = stubPendingFetch();

    const svc = newService();
    const pA = catchError(
      svc.listIndicators({ query: 'DTP3', limit: 20, offset: 0 }, createMockContext()),
    );

    await vi.advanceTimersByTimeAsync(15_000);
    const pB = svc.listIndicators({ query: 'R&D', limit: 20, offset: 0 }, createMockContext());
    expect(pending.calls).toBe(1);

    // At t = 30s, caller A times out, but caller B is still within its 30s window.
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await pA)?.code).toBe(JsonRpcErrorCode.Timeout);
    expect(pending.signal!.aborted).toBe(false);

    // At t = 32s, upstream completes and resolves caller B.
    await vi.advanceTimersByTimeAsync(2_000);
    pending.resolve!(
      Response.json({ '@odata.count': SAMPLE_CATALOG.length, value: SAMPLE_CATALOG }),
    );
    const resB = await pB;
    expect(resB.indicators.map((i) => i.indicatorCode)).toEqual(['GB_XPD_RSDV']);
    expect(pending.calls).toBe(1);
  });

  it('aborts upstream when the sole waiter times out and rejects already-aborted callers with zero calls (#54)', async () => {
    const pending = stubPendingFetch();

    const svc = newService();
    const preAborted = new AbortController();
    preAborted.abort();
    const preErr = await catchError(
      svc.listIndicators(
        { query: 'DTP3', limit: 20, offset: 0 },
        createMockContext({ signal: preAborted.signal }),
      ),
    );
    expect(preErr?.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(pending.calls).toBe(0);

    const timeoutErr = await settle(
      svc.listIndicators({ query: 'DTP3', limit: 20, offset: 0 }, createMockContext()),
    );
    expect(timeoutErr?.code).toBe(JsonRpcErrorCode.Timeout);
    expect(pending.calls).toBe(1);
    expect(pending.signal!.aborted).toBe(true);
  });

  it('self-searches every decoded catalog entry including >20-word, NBSP, entity, and lone-surrogate names (#54)', async () => {
    const catalog = [
      ...SAMPLE_CATALOG,
      { IndicatorCode: 'SURR_1', IndicatorName: `Edge ${LONE_SURROGATE} &#8805; &#xb2; entry` },
    ];
    serveCatalog(catalog);
    const svc = newService();

    for (const row of catalog) {
      const decodedName = decodeIndicatorName(row.IndicatorName);
      const res = await svc.listIndicators(
        { query: decodedName, limit: 50, offset: 0 },
        createMockContext(),
      );
      expect(
        res.indicators.some((entry) => entry.indicatorCode === row.IndicatorCode),
        `self-search missed ${row.IndicatorCode}`,
      ).toBe(true);
    }
    expect(http.calls).toHaveLength(1);
  });

  it('does not cache a failed upstream 503 load and retries cleanly on the next search (#54)', async () => {
    let unavailable = true;
    http.route({
      match: (req) => req.url.startsWith(`${BASE}/Indicator?`),
      respond: () =>
        unavailable
          ? new Response('Service Unavailable', { status: 503 })
          : Response.json({ '@odata.count': SAMPLE_CATALOG.length, value: SAMPLE_CATALOG }),
    });
    const svc = newService();
    const err = await settle(
      svc.listIndicators({ query: 'DTP3', limit: 20, offset: 0 }, createMockContext()),
    );
    expect(err?.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(http.calls).toHaveLength(4);

    unavailable = false;
    const ok = await svc.listIndicators(
      { query: 'DTP3', limit: 20, offset: 0 },
      createMockContext(),
    );
    expect(ok.total).toBe(2);
    expect(http.calls).toHaveLength(5);
  });

  it('aborts upstream only when the last concurrent waiter cancels (#54)', async () => {
    const pending = stubPendingFetch();

    const svc = newService();
    const a = new AbortController();
    const b = new AbortController();
    const pA = catchError(
      svc.listIndicators(
        { query: 'DTP3', limit: 20, offset: 0 },
        createMockContext({ signal: a.signal }),
      ),
    );
    const pB = catchError(
      svc.listIndicators(
        { query: 'R&D', limit: 20, offset: 0 },
        createMockContext({ signal: b.signal }),
      ),
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(pending.calls).toBe(1);

    a.abort();
    expect((await pA)?.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(pending.signal!.aborted).toBe(false);

    b.abort();
    expect((await pB)?.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(pending.signal!.aborted).toBe(true);
  });
});
