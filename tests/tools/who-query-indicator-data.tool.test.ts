/**
 * @fileoverview Tests for the who_query_indicator_data tool.
 * @module tests/tools/who-query-indicator-data.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { whoQueryIndicatorData } from '@/mcp-server/tools/definitions/who-query-indicator-data.tool.js';
import * as ghoServiceModule from '@/services/gho/gho-service.js';

const mockService = {
  queryData: vi.fn(),
};

vi.spyOn(ghoServiceModule, 'getGhoService').mockReturnValue(mockService as never);

const sampleRow = {
  indicatorCode: 'WHOSIS_000001',
  spatialDimType: 'COUNTRY',
  spatialDim: 'JPN',
  year: 2021,
  numericValue: 84.5,
  displayValue: '84.5',
};

type ContractResult = Awaited<ReturnType<typeof runToolContract>>;

/** The assembled content[] text a content-only client reads: rows, filter trailer, notice. */
const textOf = (result: ContractResult): string =>
  result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');

/** The rendered data-row lines; trailer lines open with `- **`, row lines with `- [`. */
const rowLinesOf = (result: ContractResult): string[] =>
  textOf(result)
    .split('\n')
    .filter((line) => line.startsWith('- ['));

/** The public error envelope a failed contract call carries. */
const errorOf = (result: ContractResult) =>
  (
    result.structuredContent as {
      error: { code: number; data: { reason: string; recovery?: { hint?: string } } };
    }
  ).error;

describe('whoQueryIndicatorData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('advertises the country item constraint without affecting other spatial inputs', () => {
    const schema = z.toJSONSchema(whoQueryIndicatorData.input);
    const item = schema.properties?.country_codes as { items: { pattern: string } };
    expect(item.items.pattern).toBeDefined();
    const pattern = new RegExp(item.items.pattern);
    for (const input of ['JP', 'us', ' Us ']) expect(pattern.test(input)).toBe(false);
    for (const input of ['jpn', 'ME1', 'SDN736', 'Kenya', 'ÜS', 'A2'])
      expect(pattern.test(input)).toBe(true);
    expect(
      whoQueryIndicatorData.input.safeParse({
        indicator_code: 'X',
        spatial_type: 'COUNTRY',
        spatial_codes: ['US'],
      }).success,
    ).toBe(true);
  });

  it('characterizes zero numeric values and two-sided zero bounds', () => {
    const text = JSON.stringify(
      whoQueryIndicatorData.format!({
        rows: [{ indicatorCode: 'ZERO', numericValue: 0, low: 0, high: 0 }],
      }),
    );
    expect(text).toContain('numeric=0');
    expect(text).toContain('[0–0]');
  });

  it.each([1, 2, 3])(
    'retains independent sparse dimension %i fields and one-sided bounds',
    async (slot) => {
      const rows = [
        { indicatorCode: 'SPARSE', [`dim${slot}`]: `VALUE${slot}`, low: 0 },
        { indicatorCode: 'SPARSE', [`dim${slot}Type`]: `TYPE${slot}`, high: 12 },
        {
          indicatorCode: 'SPARSE',
          [`dim${slot}Type`]: `TYPE${slot}`,
          [`dim${slot}`]: `VALUE${slot}`,
        },
      ];
      mockService.queryData.mockResolvedValue({ rows, totalRows: 3, truncated: false });
      const result = await runToolContract(whoQueryIndicatorData, { indicator_code: 'SPARSE' });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ rows });
      const text = result.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('\n');
      expect(text).toContain(`Dim${slot}: VALUE${slot}`);
      expect(text).toContain(`TYPE${slot}`);
      expect(text).toContain('[low: 0]');
      expect(text).toContain('[high: 12]');
      expect(text).not.toContain('undefined');
      expect(text).not.toContain('numeric=');
    },
  );

  it('wires positional filters and composes empty, precedence and truncation notices', async () => {
    mockService.queryData.mockResolvedValue({ rows: [sampleRow], totalRows: 3, truncated: true });
    const result = await runToolContract(whoQueryIndicatorData, {
      indicator_code: 'WHOSIS_000001',
      country_codes: [],
      region_codes: [],
      sex: 'SEX_FMLE',
      dim1_value: 'IGNORED',
      dim2_value: 'AGEGROUP_DAYS0-27',
      dim3_value: 'CHILDCAUSE_CH9',
      limit: 1,
    });
    expect(result.isError).toBeFalsy();
    expect(mockService.queryData.mock.calls[0]![0]).toMatchObject({
      dim2Value: 'AGEGROUP_DAYS0-27',
      dim3Value: 'CHILDCAUSE_CH9',
    });
    expect(mockService.queryData.mock.calls[0]![0]).not.toHaveProperty('dim1Value');
    expect(result.structuredContent).toMatchObject({
      appliedFilters: {
        sex: 'SEX_FMLE',
        dim2Value: 'AGEGROUP_DAYS0-27',
        dim3Value: 'CHILDCAUSE_CH9',
      },
      truncated: true,
      nextOffset: 1,
    });
    expect(
      (result.structuredContent as { appliedFilters: object }).appliedFilters,
    ).not.toHaveProperty('dim1Value');
    for (const segment of [
      'country_codes',
      'region_codes',
      'dim1_value',
      'sex',
      'Request offset 1',
    ]) {
      expect((result.structuredContent as { notice: string }).notice).toContain(segment);
      expect(JSON.stringify(result.content)).toContain(segment);
    }
  });

  it.each([
    { offset: 0, truncated: false, missing: true },
    { offset: 0, truncated: true, missing: false },
    { offset: 1, truncated: false, missing: false },
  ])(
    'reports unmatched spatial codes only on a complete first page: %j',
    async ({ offset, truncated, missing }) => {
      mockService.queryData.mockResolvedValue({
        rows: [sampleRow],
        totalRows: truncated ? 3 : 1,
        truncated,
      });
      const result = await runToolContract(whoQueryIndicatorData, {
        indicator_code: 'WHOSIS_000001',
        country_codes: ['jpn', 'NOT_REAL'],
        offset,
      });
      const notice = (result.structuredContent as { notice?: string }).notice ?? '';
      expect(notice.includes('unknown code or no data for these filters')).toBe(missing);
      expect(notice.includes('across all pages')).toBe(!missing);
      expect(textOf(result).includes('across all pages')).toBe(!missing);
      if (missing) {
        expect(notice).toContain('NOT_REAL');
        expect(notice).not.toContain('jpn');
      }
    },
  );

  it('ignores all empty dimension strings without echoing them', async () => {
    mockService.queryData.mockResolvedValue({ rows: [sampleRow], totalRows: 1, truncated: false });
    const result = await runToolContract(whoQueryIndicatorData, {
      indicator_code: 'WHOSIS_000001',
      dim1_value: '',
      dim2_value: '',
      dim3_value: '',
    });
    const structured = result.structuredContent as { notice: string; appliedFilters: object };
    for (const slot of [1, 2, 3]) {
      expect(structured.notice).toContain(`dim${slot}_value`);
      expect(structured.appliedFilters).not.toHaveProperty(`dim${slot}Value`);
      expect(mockService.queryData.mock.calls[0]![0]).not.toHaveProperty(`dim${slot}Value`);
    }
  });

  it('escapes upstream row values, effective filters and notices without changing structured values', async () => {
    const value = '*literal* [label](https://example.com) <b>text</b> &copy;';
    mockService.queryData.mockResolvedValue({
      rows: [{ indicatorCode: value, comments: value }],
      totalRows: 1,
      truncated: false,
    });
    const result = await runToolContract(whoQueryIndicatorData, {
      indicator_code: value,
      country_codes: [value],
    });
    expect(result.structuredContent).toMatchObject({
      rows: [{ indicatorCode: value, comments: value }],
      appliedFilters: { indicatorCode: value },
    });
    const text = result.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n');
    expect(text).not.toContain(value);
    expect(text).toContain('\\*literal\\*');
    expect(text).toContain('\\<b>text\\</b>');
  });

  it('returns data rows with enrichment for a valid query', async () => {
    mockService.queryData.mockResolvedValue({
      rows: [sampleRow],
      totalRows: 1,
      truncated: false,
    });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({
      indicator_code: 'WHOSIS_000001',
      country_codes: ['JPN'],
    });
    const result = await whoQueryIndicatorData.handler(input, ctx);
    expect(result.rows).toHaveLength(1);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.totalRows).toBe(1);
    expect(enrichment.appliedFilters).toMatchObject({
      indicatorCode: 'WHOSIS_000001',
      spatialFilter: 'country_codes: JPN',
    });
    expect(enrichment.notice).toBeUndefined();
  });

  it('sets truncation notice in enrichment when results are truncated', async () => {
    mockService.queryData.mockResolvedValue({
      rows: Array.from({ length: 25 }, (_, i) => ({ ...sampleRow, year: 2000 + i })),
      totalRows: 5000,
      truncated: true,
    });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({ indicator_code: 'WHOSIS_000001' });
    const result = await whoQueryIndicatorData.handler(input, ctx);
    expect(result.rows).toHaveLength(25);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.totalRows).toBe(5000);
    expect(enrichment.notice).toBeDefined();
    expect(enrichment.notice).toContain('5000');
  });

  it('echoes year range and sex filters in enrichment', async () => {
    mockService.queryData.mockResolvedValue({ rows: [sampleRow], totalRows: 1, truncated: false });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({
      indicator_code: 'WHOSIS_000001',
      year_from: 2010,
      year_to: 2020,
      sex: 'SEX_FMLE',
    });
    await whoQueryIndicatorData.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.appliedFilters).toMatchObject({
      yearRange: '2010–2020',
      sex: 'SEX_FMLE',
    });
  });

  it('throws ambiguous_spatial_filter when multiple spatial types provided', async () => {
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({
      indicator_code: 'WHOSIS_000001',
      country_codes: ['JPN'],
      region_codes: ['EUR'],
    });
    await expect(whoQueryIndicatorData.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'ambiguous_spatial_filter' },
    });
  });

  it('throws no_data when the service returns no rows', async () => {
    mockService.queryData.mockResolvedValue({ rows: [], totalRows: 0, truncated: false });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({
      indicator_code: 'WHOSIS_000001',
      country_codes: ['XXX'],
    });
    await expect(whoQueryIndicatorData.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'no_data' },
    });
  });

  it('formats output with all row fields', () => {
    const output = {
      rows: [
        {
          indicatorCode: 'WHOSIS_000001',
          spatialDimType: 'COUNTRY',
          spatialDim: 'JPN',
          parentLocation: 'Western Pacific',
          parentLocationCode: 'WPR',
          year: 2021,
          dim1Type: 'SEX',
          dim1: 'SEX_BTSX',
          dim2Type: 'AGEGROUP',
          dim2: 'AGE_0-4',
          numericValue: 84.5,
          low: 84.0,
          high: 85.0,
          displayValue: '84.5 [84.0-85.0]',
          comments: 'Estimated',
        },
      ],
    };
    const blocks = whoQueryIndicatorData.format!(output);
    const text = (blocks[0] as { type: 'text'; text: string }).text;
    expect(text).toContain('WHOSIS_000001');
    expect(text).toContain('2021');
    expect(text).toContain('JPN');
    expect(text).toContain('84.5');
    expect(text).toContain('84.0');
    expect(text).toContain('85.0');
    expect(text).toContain('SEX_BTSX');
    expect(text).toContain('AGE_0-4');
    expect(text).toContain('Estimated');
  });

  it('format labels the parent region instead of slash-joining it onto the location (#15)', () => {
    const blocks = whoQueryIndicatorData.format!({
      rows: [
        {
          indicatorCode: 'WHOSIS_000001',
          spatialDimType: 'COUNTRY',
          spatialDim: 'JPN',
          parentLocation: 'Western Pacific',
          parentLocationCode: 'WPR',
          year: 2021,
        },
      ],
    });
    const text = (blocks[0] as { type: 'text'; text: string }).text;

    expect(text).toContain('COUNTRY / JPN — parent: Western Pacific (WPR)');
    // The old rendering read as though Western Pacific sat under Japan.
    expect(text).not.toContain('JPN / Western Pacific');
  });

  it('format omits the parent segment on a region row (#15)', () => {
    const blocks = whoQueryIndicatorData.format!({
      rows: [
        {
          indicatorCode: 'WHOSIS_000001',
          spatialDimType: 'REGION',
          spatialDim: 'EUR',
          year: 2021,
          numericValue: 79.3,
        },
      ],
    });
    const text = (blocks[0] as { type: 'text'; text: string }).text;

    expect(text).toContain('REGION / EUR');
    expect(text).not.toContain('parent:');
    expect(text).not.toContain('undefined');
  });

  it('format renders the parent segment per row across a mixed page (#15)', () => {
    const blocks = whoQueryIndicatorData.format!({
      rows: [
        {
          indicatorCode: 'WHOSIS_000001',
          spatialDimType: 'COUNTRY',
          spatialDim: 'JPN',
          parentLocation: 'Western Pacific',
          parentLocationCode: 'WPR',
          year: 2021,
        },
        {
          indicatorCode: 'WHOSIS_000001',
          spatialDimType: 'WORLDBANKINCOMEGROUP',
          spatialDim: 'WB_HI',
          year: 2021,
        },
      ],
    });
    const lines = (blocks[0] as { type: 'text'; text: string }).text.split('\n');

    expect(lines.filter((line) => line.includes('parent:'))).toHaveLength(1);
    expect(lines.find((line) => line.includes('WB_HI'))).not.toContain('parent:');
  });

  it('carries the parent fields onto structuredContent (#15)', async () => {
    mockService.queryData.mockResolvedValue({
      rows: [
        { ...sampleRow, parentLocation: 'Western Pacific', parentLocationCode: 'WPR' },
        { ...sampleRow, spatialDimType: 'REGION', spatialDim: 'EUR' },
      ],
      totalRows: 2,
      truncated: false,
    });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({ indicator_code: 'WHOSIS_000001' });
    const result = await whoQueryIndicatorData.handler(input, ctx);

    // Both consumption paths carry the same data: structuredContent here, content[] above.
    expect(whoQueryIndicatorData.output.parse(result).rows).toMatchObject([
      { parentLocation: 'Western Pacific', parentLocationCode: 'WPR' },
      {},
    ]);
    expect(result.rows[1]).not.toHaveProperty('parentLocation');
  });

  it('formats sparse rows without optional fields', () => {
    const output = {
      rows: [
        {
          indicatorCode: 'WHOSIS_000001',
          year: 2020,
        },
      ],
    };
    const blocks = whoQueryIndicatorData.format!(output);
    const text = (blocks[0] as { type: 'text'; text: string }).text;
    expect(text).toContain('WHOSIS_000001');
    expect(text).toContain('2020');
  });

  it('formats rows with absent year using em dash placeholder', () => {
    const output = {
      rows: [
        {
          indicatorCode: 'WHOSIS_000001',
        },
      ],
    };
    const blocks = whoQueryIndicatorData.format!(output);
    const text = (blocks[0] as { type: 'text'; text: string }).text;
    expect(text).toContain('WHOSIS_000001');
    expect(text).not.toContain('undefined');
    expect(text).toContain('**—**');
  });

  it('passes rows with absent year through handler without error', async () => {
    mockService.queryData.mockResolvedValue({
      rows: [{ indicatorCode: 'WHOSIS_000001' }],
      totalRows: 1,
      truncated: false,
    });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({ indicator_code: 'WHOSIS_000001' });
    const result = await whoQueryIndicatorData.handler(input, ctx);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.year).toBeUndefined();
  });
});

describe('whoQueryIndicatorData — ordering (#13)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('preserves a period label without inventing a reporting year', async () => {
    mockService.queryData.mockResolvedValue({
      rows: [{ indicatorCode: 'OTHER', period: 'Round *A*' }],
      totalRows: 1,
      truncated: false,
    });
    const result = await runToolContract(whoQueryIndicatorData, { indicator_code: 'OTHER' });
    expect(result.structuredContent).toHaveProperty('rows', [
      { indicatorCode: 'OTHER', period: 'Round *A*' },
    ]);
    expect(textOf(result)).toContain('**—** | period: Round \\*A\\*');
  });

  it('threads the default most-recent-first ordering into the service call', async () => {
    mockService.queryData.mockResolvedValue({ rows: [sampleRow], totalRows: 1, truncated: false });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({ indicator_code: 'WHOSIS_000001' });
    await whoQueryIndicatorData.handler(input, ctx);

    expect(mockService.queryData).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: 'TimeDim desc,SpatialDim,Dim1,Id' }),
      ctx,
    );
  });

  it('threads the ascending ordering when sort=year_asc', async () => {
    mockService.queryData.mockResolvedValue({ rows: [sampleRow], totalRows: 1, truncated: false });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({
      indicator_code: 'WHOSIS_000001',
      sort: 'year_asc',
    });
    await whoQueryIndicatorData.handler(input, ctx);

    expect(mockService.queryData).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: 'TimeDim asc,SpatialDim,Dim1,Id' }),
      ctx,
    );
  });

  it('echoes the applied ordering in appliedFilters on both consumption paths', async () => {
    mockService.queryData.mockResolvedValue({ rows: [sampleRow], totalRows: 1, truncated: false });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({
      indicator_code: 'WHOSIS_000001',
      sort: 'year_asc',
    });
    await whoQueryIndicatorData.handler(input, ctx);

    // structuredContent surface
    const filters = getEnrichment(ctx).appliedFilters as { ordering?: string };
    expect(filters.ordering).toBe('earliest first (year_asc)');

    // content[] surface — the trailer render is what a content-only client reads
    const trailer = whoQueryIndicatorData.enrichmentTrailer!.appliedFilters!.render!(
      filters as never,
    );
    expect(trailer).toContain('Ordering:');
    expect(trailer).toContain('earliest first (year_asc)');
  });

  it('names the returned slice in the truncation notice', async () => {
    mockService.queryData.mockResolvedValue({
      rows: Array.from({ length: 25 }, () => sampleRow),
      totalRows: 12936,
      truncated: true,
    });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({ indicator_code: 'WHOSIS_000001' });
    await whoQueryIndicatorData.handler(input, ctx);

    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain('most recent 25 of 12936 rows');
  });

  it('sorts a row with an absent year alongside dated rows without crashing', async () => {
    mockService.queryData.mockResolvedValue({
      rows: [sampleRow, { indicatorCode: 'WHOSIS_000001', numericValue: 1 }],
      totalRows: 2,
      truncated: false,
    });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({ indicator_code: 'WHOSIS_000001' });
    const result = await whoQueryIndicatorData.handler(input, ctx);

    expect(result.rows).toHaveLength(2);
    expect(result.rows[1]!.year).toBeUndefined();
    const text = (
      whoQueryIndicatorData.format!(result as never)[0] as { type: 'text'; text: string }
    ).text;
    expect(text).not.toContain('undefined');
  });
});

describe('whoQueryIndicatorData — offset paging (#8)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const page = (start: number, size: number) =>
    Array.from({ length: size }, (_, i) => ({ ...sampleRow, year: 2000 + start + i }));

  it('defaults offset to 0 and reproduces single-page behavior', async () => {
    mockService.queryData.mockResolvedValue({ rows: [sampleRow], totalRows: 1, truncated: false });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({ indicator_code: 'WHOSIS_000001' });
    await whoQueryIndicatorData.handler(input, ctx);

    expect(mockService.queryData).toHaveBeenCalledWith(expect.objectContaining({ offset: 0 }), ctx);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.offset).toBe(0);
    expect(enrichment.hasMore).toBe(false);
    expect(enrichment.nextOffset).toBeUndefined();
    expect(enrichment.notice).toBeUndefined();
  });

  it('threads a non-zero offset through and advertises a reachable next page', async () => {
    mockService.queryData.mockResolvedValue({
      rows: page(25, 25),
      totalRows: 12936,
      truncated: true,
    });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({
      indicator_code: 'WHOSIS_000001',
      offset: 25,
    });
    await whoQueryIndicatorData.handler(input, ctx);

    expect(mockService.queryData).toHaveBeenCalledWith(
      expect.objectContaining({ offset: 25, limit: 25 }),
      ctx,
    );
    const enrichment = getEnrichment(ctx);
    expect(enrichment.offset).toBe(25);
    expect(enrichment.hasMore).toBe(true);
    expect(enrichment.nextOffset).toBe(50);
    expect(enrichment.pageInfo).toBe('offset 25, showing 25 of 12936');
    // Never advertise an offset that cannot return a row.
    expect(enrichment.nextOffset as number).toBeLessThan(enrichment.totalRows as number);
  });

  it('returns disjoint rows across two pages of the same query', async () => {
    const ctxA = createMockContext({ errors: whoQueryIndicatorData.errors });
    mockService.queryData.mockResolvedValue({ rows: page(0, 3), totalRows: 9, truncated: true });
    const first = await whoQueryIndicatorData.handler(
      whoQueryIndicatorData.input.parse({ indicator_code: 'WHOSIS_000001', limit: 3 }),
      ctxA,
    );

    const ctxB = createMockContext({ errors: whoQueryIndicatorData.errors });
    mockService.queryData.mockResolvedValue({ rows: page(3, 3), totalRows: 9, truncated: true });
    const second = await whoQueryIndicatorData.handler(
      whoQueryIndicatorData.input.parse({
        indicator_code: 'WHOSIS_000001',
        limit: 3,
        offset: getEnrichment(ctxA).nextOffset as number,
      }),
      ctxB,
    );

    expect(getEnrichment(ctxA).nextOffset).toBe(3);
    const firstYears = first.rows.map((r) => r.year);
    const secondYears = second.rows.map((r) => r.year);
    expect(firstYears.some((y) => secondYears.includes(y))).toBe(false);
    expect(getEnrichment(ctxB).pageInfo).toBe('offset 3, showing 3 of 9');
  });

  it('returns an empty page (not no_data) when the offset runs past the end', async () => {
    mockService.queryData.mockResolvedValue({ rows: [], totalRows: 66, truncated: false });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({
      indicator_code: 'WHOSIS_000001',
      offset: 200,
    });
    const result = await whoQueryIndicatorData.handler(input, ctx);

    expect(result.rows).toEqual([]);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.hasMore).toBe(false);
    expect(enrichment.nextOffset).toBeUndefined();
    expect(enrichment.notice).toContain('66 rows');
    expect(enrichment.notice).toContain('last reachable offset is 65');
    // format() sees only the domain payload, so the disclosure has to live in the notice.
    const text = (
      whoQueryIndicatorData.format!(result as never)[0] as { type: 'text'; text: string }
    ).text;
    expect(text).toContain('Rows returned: 0');
  });

  it('treats an offset exactly equal to totalRows as past the end', async () => {
    mockService.queryData.mockResolvedValue({ rows: [], totalRows: 66, truncated: false });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({
      indicator_code: 'WHOSIS_000001',
      offset: 66,
    });
    await expect(whoQueryIndicatorData.handler(input, ctx)).resolves.toMatchObject({ rows: [] });
    expect(getEnrichment(ctx).notice).toContain('last reachable offset is 65');
  });

  it('still throws no_data when nothing matched the filters at all', async () => {
    mockService.queryData.mockResolvedValue({ rows: [], totalRows: 0, truncated: false });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({
      indicator_code: 'WHOSIS_000001',
      offset: 200,
    });
    await expect(whoQueryIndicatorData.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'no_data' },
    });
  });

  it('writes exactly one notice carrying every applicable segment', async () => {
    mockService.queryData.mockResolvedValue({
      rows: page(0, 25),
      totalRows: 12936,
      truncated: true,
    });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({ indicator_code: 'WHOSIS_000001' });
    await whoQueryIndicatorData.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    // truncated + paging guidance must coexist in one string; the framework's
    // enrich.truncated() default text must not have clobbered the composed notice.
    expect(enrichment.truncated).toBe(true);
    expect(enrichment.notice).toContain('most recent 25 of 12936 rows');
    expect(enrichment.notice).toContain('Request offset 25 for the next page');
    expect(enrichment.notice).not.toContain('Results capped at');
  });
});

describe('whoQueryIndicatorData — inverted year range (#9)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects year_from > year_to before querying upstream', async () => {
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({
      indicator_code: 'WHOSIS_000001',
      country_codes: ['JPN'],
      year_from: 2025,
      year_to: 2020,
      limit: 5,
    });
    await expect(whoQueryIndicatorData.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_year_range' },
    });
    expect(mockService.queryData).not.toHaveBeenCalled();
  });

  it('accepts year_from === year_to as a single-year query', async () => {
    mockService.queryData.mockResolvedValue({ rows: [sampleRow], totalRows: 1, truncated: false });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({
      indicator_code: 'WHOSIS_000001',
      year_from: 2021,
      year_to: 2021,
    });
    await expect(whoQueryIndicatorData.handler(input, ctx)).resolves.toMatchObject({
      rows: [sampleRow],
    });
  });

  it('still fails on ambiguous_spatial_filter first when both checks are violated', async () => {
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({
      indicator_code: 'WHOSIS_000001',
      country_codes: ['JPN'],
      region_codes: ['EUR'],
      year_from: 2025,
      year_to: 2020,
    });
    await expect(whoQueryIndicatorData.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'ambiguous_spatial_filter' },
    });
  });
});

describe('whoQueryIndicatorData — rejected query propagation (#12)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('re-wraps a service invalid_query into the typed contract failure with a recovery hint', async () => {
    mockService.queryData.mockRejectedValue({ data: { reason: 'invalid_query' } });
    // The declared hint is filled by the tool pipeline, not the throw site, so this runs
    // the definition through its contract boundary rather than calling the handler.
    const result = await runToolContract(whoQueryIndicatorData, {
      indicator_code: 'WHOSIS_000001',
      country_codes: ["J'PN"],
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'invalid_query',
          recovery: { hint: expect.stringContaining('who_list_dimension_values') },
        },
      },
    });
  });

  it('does not echo the upstream query string in the client-facing failure', async () => {
    mockService.queryData.mockRejectedValue({ data: { reason: 'invalid_query' } });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({
      indicator_code: 'WHOSIS_000001',
      country_codes: ["J'PN"],
    });
    const err = await Promise.resolve(whoQueryIndicatorData.handler(input, ctx)).catch(
      (e: unknown) => e,
    );
    const serialized = JSON.stringify(err);
    expect(serialized).not.toContain('%24');
    expect(serialized).not.toContain('ghoapi');
  });
});

describe('whoQueryIndicatorData — malformed indicator code (#18)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('re-wraps a service malformed_identifier into the typed contract failure', async () => {
    mockService.queryData.mockRejectedValue({ data: { reason: 'malformed_identifier' } });

    const result = await runToolContract(whoQueryIndicatorData, { indicator_code: '\uD800' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'malformed_identifier',
          // The service names its own parameter; the tool names the input field the
          // caller actually set.
          recovery: { hint: expect.stringContaining('indicator_code') },
        },
      },
    });
  });

  it('does not echo the rejected code back to the client', async () => {
    mockService.queryData.mockRejectedValue({ data: { reason: 'malformed_identifier' } });
    const ctx = createMockContext({ errors: whoQueryIndicatorData.errors });
    const input = whoQueryIndicatorData.input.parse({ indicator_code: '\uD800' });

    const err = await Promise.resolve(whoQueryIndicatorData.handler(input, ctx)).catch(
      (e: unknown) => e,
    );
    expect(JSON.stringify(err)).not.toContain('\\ud800');
  });
});

describe('whoQueryIndicatorData — data source (#39)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /** One NUTRITION_564-shaped estimate; two of them differ only in their source. */
  const sourcedRow = (dataSourceDim: string, numericValue: number) => ({
    ...sampleRow,
    indicatorCode: 'NUTRITION_564',
    spatialDim: 'BGD',
    year: 1992,
    dim1Type: 'SEX',
    dim1: 'SEX_BTSX',
    dataSourceDimType: 'DATASOURCE',
    dataSourceDim,
    numericValue,
    displayValue: String(numericValue),
  });

  it('carries the data-source coordinate on both surfaces, so two sources stay distinguishable', async () => {
    const rows = [
      sourcedRow('DATASOURCE_NLIS_312831', 16.7),
      sourcedRow('DATASOURCE_NLIS_311568', 18.8),
    ];
    mockService.queryData.mockResolvedValue({ rows, totalRows: 2, truncated: false });

    const result = await runToolContract(whoQueryIndicatorData, {
      indicator_code: 'NUTRITION_564',
      country_codes: ['BGD'],
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ rows });
    const lines = rowLinesOf(result);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('| SEX: SEX_BTSX | DATASOURCE: DATASOURCE_NLIS_312831 display=16.7');
    expect(lines[1]).toContain('| SEX: SEX_BTSX | DATASOURCE: DATASOURCE_NLIS_311568 display=18.8');
  });

  it('threads data_source to the service and echoes it in appliedFilters and the trailer', async () => {
    mockService.queryData.mockResolvedValue({
      rows: [sourcedRow('DATASOURCE_NLIS_312831', 16.7)],
      totalRows: 1,
      truncated: false,
    });

    const result = await runToolContract(whoQueryIndicatorData, {
      indicator_code: 'NUTRITION_564',
      country_codes: ['BGD'],
      data_source: 'DATASOURCE_NLIS_312831',
    });

    expect(mockService.queryData.mock.calls[0]![0]).toMatchObject({
      countryCodes: ['BGD'],
      dataSource: 'DATASOURCE_NLIS_312831',
    });
    expect(result.structuredContent).toMatchObject({
      appliedFilters: {
        spatialFilter: 'country_codes: BGD',
        dataSource: 'DATASOURCE_NLIS_312831',
      },
    });
    expect(textOf(result)).toContain('- **Data source:** DATASOURCE_NLIS_312831');
  });

  it('ignores an empty data_source with a notice and sends no predicate', async () => {
    mockService.queryData.mockResolvedValue({ rows: [sampleRow], totalRows: 1, truncated: false });

    const result = await runToolContract(whoQueryIndicatorData, {
      indicator_code: 'WHOSIS_000001',
      data_source: '',
    });

    expect(mockService.queryData.mock.calls[0]![0]).not.toHaveProperty('dataSource');
    const structured = result.structuredContent as { notice?: string; appliedFilters: object };
    expect(structured.notice).toBe('Ignored data_source: the string is empty.');
    expect(structured.appliedFilters).not.toHaveProperty('dataSource');
    expect(textOf(result)).toContain('Ignored data_source: the string is empty.');
    expect(textOf(result)).not.toContain('Data source:');
  });

  it.each([
    [{ country_codes: ['BGD'] }, { countryCodes: ['BGD'] }],
    [{ region_codes: ['SEAR'] }, { regionCodes: ['SEAR'] }],
    [{ income_group_codes: ['WB_LMI'] }, { incomeGroupCodes: ['WB_LMI'] }],
    [{ spatial_type: 'GLOBAL' }, { spatialType: 'GLOBAL' }],
  ])(
    'composes data_source with %j without counting it as a spatial filter',
    async (spatial, wired) => {
      mockService.queryData.mockResolvedValue({
        rows: [sampleRow],
        totalRows: 1,
        truncated: false,
      });

      const result = await runToolContract(whoQueryIndicatorData, {
        indicator_code: 'NUTRITION_564',
        ...spatial,
        data_source: 'DATASOURCE_NLIS_312831',
      });

      expect(result.isError).toBeFalsy();
      expect(mockService.queryData.mock.calls[0]![0]).toMatchObject({
        ...wired,
        dataSource: 'DATASOURCE_NLIS_312831',
      });
    },
  );

  it('renders a sparse data-source coordinate without inventing the missing half', () => {
    const text = (
      whoQueryIndicatorData.format!({
        rows: [
          { indicatorCode: 'X', dataSourceDimType: 'DATASOURCE' },
          { indicatorCode: 'X', dataSourceDim: 'DATASOURCE_A' },
          { indicatorCode: 'X' },
        ],
      })[0] as { type: 'text'; text: string }
    ).text;
    const lines = text.split('\n').filter((line) => line.startsWith('- ['));

    expect(lines[0]).toMatch(/\| DATASOURCE$/);
    expect(lines[1]).toContain('| DataSource: DATASOURCE_A');
    expect(lines[2]).not.toMatch(/DATASOURCE|DataSource/);
    expect(text).not.toContain('undefined');
  });
});

describe('whoQueryIndicatorData — aggregate spatial types (#40)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const aggregateRow = (spatialDimType: string, spatialDim: string, year: number) => ({
    ...sampleRow,
    spatialDimType,
    spatialDim,
    year,
  });

  it('threads spatial_type alone and echoes it as the active spatial filter', async () => {
    mockService.queryData.mockResolvedValue({
      rows: [2023, 2022, 2021].map((year) => aggregateRow('GLOBAL', 'GLOBAL', year)),
      totalRows: 3,
      truncated: false,
    });

    const result = await runToolContract(whoQueryIndicatorData, {
      indicator_code: 'WHOSIS_000001',
      spatial_type: 'GLOBAL',
      sex: 'SEX_BTSX',
      year_from: 2021,
    });

    expect(result.isError).toBeFalsy();
    const params = mockService.queryData.mock.calls[0]![0];
    expect(params).toMatchObject({ spatialType: 'GLOBAL', sex: 'SEX_BTSX', yearFrom: 2021 });
    expect(params).not.toHaveProperty('spatialCodes');
    const structured = result.structuredContent as {
      appliedFilters: { spatialFilter?: string };
      notice?: string;
    };
    expect(structured.appliedFilters.spatialFilter).toBe('spatial_type: GLOBAL');
    expect(structured.notice).toBeUndefined();
    expect(textOf(result)).toContain('- **Spatial:** spatial_type: GLOBAL');
    expect(rowLinesOf(result)).toHaveLength(3);
  });

  it('narrows to spatial_codes, echoes both, and names the unmatched code on a complete first page', async () => {
    mockService.queryData.mockResolvedValue({
      rows: [2021, 2019].map((year) => aggregateRow('WORLDBANKREGION', 'WB_SSA', year)),
      totalRows: 2,
      truncated: false,
    });

    const result = await runToolContract(whoQueryIndicatorData, {
      indicator_code: 'UHC_INDEX_REPORTED',
      spatial_type: 'WORLDBANKREGION',
      spatial_codes: ['WB_SSA', 'NOPE'],
    });

    expect(mockService.queryData.mock.calls[0]![0]).toMatchObject({
      spatialType: 'WORLDBANKREGION',
      spatialCodes: ['WB_SSA', 'NOPE'],
    });
    expect(result.structuredContent).toMatchObject({
      appliedFilters: {
        spatialFilter: 'spatial_type: WORLDBANKREGION; spatial_codes: WB_SSA,NOPE',
      },
      notice: 'Spatial codes with unknown code or no data for these filters: NOPE.',
    });
    expect(textOf(result)).toContain(
      '- **Spatial:** spatial_type: WORLDBANKREGION; spatial_codes: WB_SSA,NOPE',
    );
    expect(textOf(result)).toContain('unknown code or no data for these filters: NOPE.');
  });

  it.each(['country_codes', 'region_codes', 'income_group_codes'])(
    'rejects spatial_type beside %s as ambiguous before any upstream call',
    async (field) => {
      const result = await runToolContract(whoQueryIndicatorData, {
        indicator_code: 'WHOSIS_000001',
        spatial_type: 'GLOBAL',
        [field]: ['X'],
      });

      expect(result.isError).toBe(true);
      expect(errorOf(result).data.reason).toBe('ambiguous_spatial_filter');
      expect(errorOf(result).data.recovery?.hint).toContain('spatial_type');
      expect(textOf(result)).toContain('spatial_type');
      expect(mockService.queryData).not.toHaveBeenCalled();
    },
  );

  it('lists spatial_type in the ambiguous_spatial_filter contract entry', () => {
    const entry = whoQueryIndicatorData.errors!.find(
      (e) => e.reason === 'ambiguous_spatial_filter',
    )!;
    expect(entry.when).toContain('spatial_type');
    expect(entry.recovery).toContain('spatial_type');
  });

  it.each([
    { spatial_codes: ['WB_SSA'] },
    { spatial_type: '', spatial_codes: ['WB_SSA'] },
    { country_codes: ['JPN'], spatial_codes: ['WB_SSA'] },
  ])(
    'rejects non-empty spatial_codes without spatial_type before any upstream call: %j',
    async (filters) => {
      const result = await runToolContract(whoQueryIndicatorData, {
        indicator_code: 'WHOSIS_000001',
        ...filters,
      });

      expect(result.isError).toBe(true);
      expect(errorOf(result).code).toBe(JsonRpcErrorCode.ValidationError);
      expect(errorOf(result).data.reason).toBe('spatial_codes_without_type');
      expect(errorOf(result).data.recovery?.hint).toContain('spatial_type');
      expect(textOf(result)).toContain('spatial_type');
      expect(mockService.queryData).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ spatial_type: '' }, {}, undefined, 'Ignored spatial_type: the string is empty.'],
    [
      { spatial_type: '', country_codes: ['JPN'] },
      { countryCodes: ['JPN'] },
      'country_codes: JPN',
      'Ignored spatial_type: the string is empty.',
    ],
    [
      { spatial_type: 'GLOBAL', spatial_codes: [] },
      { spatialType: 'GLOBAL' },
      'spatial_type: GLOBAL',
      'Ignored spatial_codes: the array is empty.',
    ],
    [{ spatial_codes: [] }, {}, undefined, 'Ignored spatial_codes: the array is empty.'],
  ])(
    'ignores an empty %j with a notice instead of filtering on it',
    async (filters, wired, echo, notice) => {
      mockService.queryData.mockResolvedValue({
        rows: [sampleRow],
        totalRows: 1,
        truncated: false,
      });

      const result = await runToolContract(whoQueryIndicatorData, {
        indicator_code: 'WHOSIS_000001',
        ...filters,
      });

      expect(result.isError).toBeFalsy();
      const params = mockService.queryData.mock.calls[0]![0];
      expect(params).toMatchObject(wired);
      if (!('spatialType' in wired)) expect(params).not.toHaveProperty('spatialType');
      expect(params).not.toHaveProperty('spatialCodes');
      const structured = result.structuredContent as {
        appliedFilters: { spatialFilter?: string };
        notice?: string;
      };
      expect(structured.appliedFilters.spatialFilter).toBe(echo);
      expect(structured.notice).toBe(notice);
      expect(textOf(result)).toContain(notice);
    },
  );
});

describe('whoQueryIndicatorData — new filter echoes across page shapes (#39, #40)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const row = { ...sampleRow, spatialDimType: 'WORLDBANKREGION', spatialDim: 'WB_SSA' };

  it.each([
    {
      shape: 'capped',
      page: { rows: [row], totalRows: 3, truncated: true },
      offset: 0,
      expected: { hasMore: true, nextOffset: 1 },
      notice: 'Request offset 1 for the next page',
    },
    {
      shape: 'under-cap',
      page: { rows: [row], totalRows: 1, truncated: false },
      offset: 0,
      expected: { hasMore: false },
      notice: undefined,
    },
    {
      shape: 'past-the-end',
      page: { rows: [], totalRows: 3, truncated: false },
      offset: 5,
      expected: { hasMore: false },
      notice: 'last reachable offset is 2',
    },
  ])(
    'echoes spatial_type, spatial_codes and data_source on a $shape page',
    async ({ page, offset, expected, notice }) => {
      mockService.queryData.mockResolvedValue(page);

      const result = await runToolContract(whoQueryIndicatorData, {
        indicator_code: 'UHC_INDEX_REPORTED',
        spatial_type: 'WORLDBANKREGION',
        spatial_codes: ['WB_SSA'],
        data_source: 'DATASOURCE_X',
        limit: 1,
        offset,
      });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        appliedFilters: {
          spatialFilter: 'spatial_type: WORLDBANKREGION; spatial_codes: WB_SSA',
          dataSource: 'DATASOURCE_X',
        },
        ...expected,
      });
      if (!('nextOffset' in expected)) {
        expect(result.structuredContent).not.toHaveProperty('nextOffset');
      }
      const text = textOf(result);
      expect(text).toContain('- **Spatial:** spatial_type: WORLDBANKREGION; spatial_codes: WB_SSA');
      expect(text).toContain('- **Data source:** DATASOURCE_X');
      const structuredNotice = (result.structuredContent as { notice?: string }).notice;
      if (notice === undefined) expect(structuredNotice).toBeUndefined();
      else {
        expect(structuredNotice).toContain(notice);
        expect(text).toContain(notice);
      }
    },
  );
});

describe('whoQueryIndicatorData — no_data recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('routes a confirmed empty indicator to search on both surfaces', async () => {
    mockService.queryData.mockResolvedValue({
      rows: [],
      totalRows: 0,
      truncated: false,
      availability: 'empty',
    });
    const result = await runToolContract(whoQueryIndicatorData, { indicator_code: 'u5mr' });
    const { data } = errorOf(result);
    expect(data.reason).toBe('indicator_empty');
    expect(data.recovery?.hint).toContain('who_search_indicators');
    expect(data.recovery?.hint).toContain('who_get_indicator_metadata');
    expect(data.recovery?.hint).toContain('10');
    expect(textOf(result)).toContain(data.recovery!.hint!);
    expect(textOf(result)).toContain('indicator_empty');
    expect(textOf(result)).not.toContain('Broaden');
  });

  it('reports an unconfirmed empty page without declaring the indicator empty', async () => {
    mockService.queryData.mockResolvedValue({
      rows: [],
      totalRows: 0,
      truncated: false,
      availability: 'unknown',
    });
    const result = await runToolContract(whoQueryIndicatorData, { indicator_code: 'imr' });
    expect(errorOf(result).data.reason).toBe('no_data');
    expect(result.structuredContent).toMatchObject({
      error: { message: expect.stringContaining('unknown') },
    });
    expect(textOf(result)).toContain('unknown');
  });

  const noDataResult = async () => {
    mockService.queryData.mockResolvedValue({ rows: [], totalRows: 0, truncated: false });
    return runToolContract(whoQueryIndicatorData, {
      indicator_code: 'MORT_100',
      country_codes: ['NGA'],
      dim3_value: 'CH9',
    });
  };

  it('suggests year sorting on both surfaces when no numeric rows match', async () => {
    mockService.queryData.mockResolvedValue({ rows: [], totalRows: 0, truncated: false });
    const result = await runToolContract(whoQueryIndicatorData, {
      indicator_code: 'SA_0000001403_ARCHIVED',
      country_codes: ['MCO'],
      sort: 'value_asc',
    });
    const { data } = errorOf(result);
    expect(data.reason).toBe('no_data');
    expect(data.recovery?.hint).toContain('year_desc');
    expect(data.recovery?.hint).toContain('without numeric values');
    expect(textOf(result)).toContain(data.recovery!.hint!);
  });

  it('characterizes the no_data failure: the declared hint on both surfaces, pointing at metadata', async () => {
    const result = await noDataResult();

    expect(result.isError).toBe(true);
    const { data } = errorOf(result);
    expect(data.reason).toBe('no_data');
    expect(data.recovery?.hint).toContain('year range');
    expect(data.recovery?.hint).toContain('who_get_indicator_metadata');
    expect(textOf(result)).toContain(data.recovery!.hint!);
  });

  it('names every filter that can empty a result and the prefixed form dim values take (#39, #40, #41)', async () => {
    const result = await noDataResult();

    const hint = errorOf(result).data.recovery!.hint!;
    for (const name of [
      'spatial_type',
      'sex',
      'dim1_value',
      'dim2_value',
      'dim3_value',
      'data_source',
      'full prefixed codes as returned in dim1, dim2, and dim3',
    ])
      expect(hint).toContain(name);
    expect(textOf(result)).toContain(hint);
  });
});

describe('whoQueryIndicatorData — definition language (#41, F2)', () => {
  const inputProperties = () =>
    (
      z.toJSONSchema(whoQueryIndicatorData.input) as {
        properties: Record<string, { description?: string }>;
      }
    ).properties;

  it('offers prefixed cross-cutting codes as dim*_value examples and says so per slot', () => {
    const properties = inputProperties();
    expect(properties.dim1_value?.description).toContain('AGEGROUP_YEARS05-14');
    for (const slot of [1, 2, 3])
      expect(properties[`dim${slot}_value`]?.description).toContain(
        `full prefixed code as returned in dim${slot}`,
      );
  });

  it('offers no unprefixed cross-cutting dimension value on any caller-visible surface', () => {
    const surface = JSON.stringify([
      whoQueryIndicatorData.description,
      z.toJSONSchema(whoQueryIndicatorData.input),
      z.toJSONSchema(whoQueryIndicatorData.output),
      whoQueryIndicatorData.errors,
    ]);
    expect(surface).not.toMatch(/(?<!AGEGROUP_)YEARS\d/);
    expect(surface).not.toMatch(/\bCH\d/);
  });

  it('says a sex filter on an indicator without SEX fails with no_data rather than returning rows (F2)', () => {
    expect(whoQueryIndicatorData.description).not.toContain('returns empty rows');
    expect(whoQueryIndicatorData.description).toContain('the call fails with no_data');
  });
});

describe('whoQueryIndicatorData — default page size (#43)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('defaults to a 25-row page and advertises the continuation on both surfaces', async () => {
    mockService.queryData.mockResolvedValue({
      rows: Array.from({ length: 25 }, (_, i) => ({ ...sampleRow, year: 2023 - i })),
      totalRows: 12936,
      truncated: true,
    });

    const result = await runToolContract(whoQueryIndicatorData, {
      indicator_code: 'WHOSIS_000001',
    });

    expect(mockService.queryData).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 25, offset: 0 }),
      expect.anything(),
    );
    expect(result.structuredContent).toMatchObject({
      hasMore: true,
      nextOffset: 25,
      pageInfo: 'offset 0, showing 25 of 12936',
    });
    expect((result.structuredContent as { notice: string }).notice).toContain(
      'Request offset 25 for the next page',
    );
    expect(textOf(result)).toContain('Request offset 25 for the next page');
    expect(rowLinesOf(result)).toHaveLength(25);
  });
});
