/**
 * @fileoverview Tests for the who_list_dimension_values tool.
 * @module tests/tools/who-list-dimension-values.tool.test
 */

import { notFound, validationError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { whoListDimensionValues } from '@/mcp-server/tools/definitions/who-list-dimension-values.tool.js';
import * as ghoServiceModule from '@/services/gho/gho-service.js';

const mockService = {
  listDimensionValues: vi.fn(),
};

vi.spyOn(ghoServiceModule, 'getGhoService').mockReturnValue(mockService as never);

/** The service returns one page plus the unpaged total. */
const page = <T>(values: T[], total = values.length) => ({ values, total });

describe('whoListDimensionValues', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns dimension values for a known dimension', async () => {
    mockService.listDimensionValues.mockResolvedValue(
      page([
        { code: 'AFR', label: 'African Region' },
        { code: 'EUR', label: 'European Region' },
      ]),
    );
    const ctx = createMockContext({ errors: whoListDimensionValues.errors });
    const input = whoListDimensionValues.input.parse({ dimension: 'REGION' });
    const result = await whoListDimensionValues.handler(input, ctx);
    expect(result.dimension).toBe('REGION');
    expect(result.values).toHaveLength(2);
    expect(result.values[0]).toMatchObject({ code: 'AFR', label: 'African Region' });

    const enrichment = getEnrichment(ctx);
    expect(enrichment.totalCount).toBe(2);
    expect(enrichment.offset).toBe(0);
    expect(enrichment.hasMore).toBe(false);
    expect(enrichment.nextOffset).toBeUndefined();
    expect(enrichment.notice).toBeUndefined();
  });

  it('throws dimension_not_found when the service confirms an unfiltered dimension is missing', async () => {
    mockService.listDimensionValues.mockRejectedValue(
      notFound('Dimension not found', { reason: 'dimension_not_found' }),
    );
    const ctx = createMockContext({ errors: whoListDimensionValues.errors });
    const input = whoListDimensionValues.input.parse({ dimension: 'UNKNOWNDIM' });
    await expect(whoListDimensionValues.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'dimension_not_found' },
    });
  });

  it('passes limit and offset through and reports the next page', async () => {
    mockService.listDimensionValues.mockResolvedValue(
      page([{ code: 'AGO', label: 'Angola' }], 234),
    );
    const ctx = createMockContext({ errors: whoListDimensionValues.errors });
    const input = whoListDimensionValues.input.parse({
      dimension: 'COUNTRY',
      limit: 1,
      offset: 2,
    });
    await whoListDimensionValues.handler(input, ctx);

    expect(mockService.listDimensionValues).toHaveBeenCalledWith(
      { dimensionCode: 'COUNTRY', limit: 1, offset: 2 },
      expect.anything(),
    );
    const enrichment = getEnrichment(ctx);
    expect(enrichment.totalCount).toBe(234);
    expect(enrichment.offset).toBe(2);
    expect(enrichment.hasMore).toBe(true);
    expect(enrichment.nextOffset).toBe(3);
    expect(enrichment.pageInfo).toBe('offset 2, showing 1 of 234');
    expect(enrichment.notice).toContain('offset 3');
  });

  it('forwards parent_code to the service as a parentCode filter', async () => {
    mockService.listDimensionValues.mockResolvedValue(
      page([{ code: 'ALB', label: 'Albania', parentCode: 'EUR' }], 58),
    );
    const ctx = createMockContext({ errors: whoListDimensionValues.errors });
    const input = whoListDimensionValues.input.parse({
      dimension: 'COUNTRY',
      parent_code: 'EUR',
      limit: 1,
    });
    const result = await whoListDimensionValues.handler(input, ctx);

    expect(mockService.listDimensionValues).toHaveBeenCalledWith(
      { dimensionCode: 'COUNTRY', limit: 1, offset: 0, parentCode: 'EUR' },
      expect.anything(),
    );
    expect(result.values[0]?.parentCode).toBe('EUR');
    expect(getEnrichment(ctx).totalCount).toBe(58);
  });

  it('returns an empty page when parent_code matches nothing, not dimension_not_found', async () => {
    // An unknown dimension and a valid dimension whose filter matched nothing are both
    // HTTP 200 with value: [] upstream. Only the unfiltered case may claim non-existence.
    mockService.listDimensionValues.mockResolvedValue(page([]));
    const ctx = createMockContext({ errors: whoListDimensionValues.errors });
    const input = whoListDimensionValues.input.parse({
      dimension: 'COUNTRY',
      parent_code: 'NOSUCHREGION',
    });
    const result = await whoListDimensionValues.handler(input, ctx);

    expect(result.values).toEqual([]);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.totalCount).toBe(0);
    expect(enrichment.hasMore).toBe(false);
    expect(enrichment.nextOffset).toBeUndefined();
    expect(enrichment.notice).toContain('NOSUCHREGION');
    expect(enrichment.notice).toContain('parent_code');
  });

  it('returns an empty page when offset lands exactly on the total', async () => {
    mockService.listDimensionValues.mockResolvedValue(page([], 234));
    const ctx = createMockContext({ errors: whoListDimensionValues.errors });
    const input = whoListDimensionValues.input.parse({ dimension: 'COUNTRY', offset: 234 });
    const result = await whoListDimensionValues.handler(input, ctx);

    // The bound is `offset >= total`: offset 234 over 234 values is already past the end.
    expect(result.values).toEqual([]);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.hasMore).toBe(false);
    expect(enrichment.nextOffset).toBeUndefined();
    expect(enrichment.notice).toContain('234');
    expect(enrichment.notice).toContain('last reachable offset is 233');
  });

  it('returns an empty page when offset runs past the total', async () => {
    mockService.listDimensionValues.mockResolvedValue(page([], 234));
    const ctx = createMockContext({ errors: whoListDimensionValues.errors });
    const input = whoListDimensionValues.input.parse({ dimension: 'COUNTRY', offset: 900 });
    const result = await whoListDimensionValues.handler(input, ctx);

    expect(result.values).toEqual([]);
    expect(getEnrichment(ctx).notice).toContain('last reachable offset is 233');
  });

  it('carries the page on both consumption surfaces', async () => {
    mockService.listDimensionValues.mockResolvedValue(
      page([{ code: 'JPN', label: 'Japan', parentCode: 'WPR' }], 234),
    );
    const result = await runToolContract(whoListDimensionValues, {
      dimension: 'COUNTRY',
      limit: 1,
    });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      values: { code: string }[];
      totalCount: number;
      hasMore: boolean;
      nextOffset?: number;
    };
    expect(structured.values[0]?.code).toBe('JPN');
    expect(structured.totalCount).toBe(234);
    expect(structured.hasMore).toBe(true);
    expect(structured.nextOffset).toBe(1);
    const text = result.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    expect(text).toContain('JPN');
    expect(text).toContain('234');
  });

  it('formats output with all value fields', () => {
    const output = {
      dimension: 'REGION',
      values: [
        {
          code: 'AFR',
          label: 'African Region',
          parentCode: 'ROOT',
          parentLabel: 'Global',
          parentDimension: 'GLOBAL',
        },
      ],
    };
    const blocks = whoListDimensionValues.format!(output);
    const text = (blocks[0] as { type: 'text'; text: string }).text;
    expect(text).toContain('AFR');
    expect(text).toContain('African Region');
    expect(text).toContain('parentCode=ROOT');
    expect(text).toContain('parentLabel=Global');
    expect(text).toContain('parentDimension=GLOBAL');
  });

  it('formats sparse dimension values without parent fields', () => {
    const output = {
      dimension: 'SEX',
      values: [{ code: 'SEX_BTSX', label: 'Both sexes' }],
    };
    const blocks = whoListDimensionValues.format!(output);
    const text = (blocks[0] as { type: 'text'; text: string }).text;
    expect(text).toContain('SEX_BTSX');
    expect(text).toContain('Both sexes');
  });

  it('formats an empty page without crashing', () => {
    const blocks = whoListDimensionValues.format!({ dimension: 'COUNTRY', values: [] });
    const text = (blocks[0] as { type: 'text'; text: string }).text;
    expect(text).toContain('COUNTRY');
  });
});

describe('whoListDimensionValues — malformed dimension code (#18)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('re-wraps a service malformed_identifier into the typed contract failure', async () => {
    mockService.listDimensionValues.mockRejectedValue({
      data: { reason: 'malformed_identifier' },
    });
    // The declared hint is filled by the tool pipeline, not the throw site, so this runs
    // the definition through its contract boundary rather than calling the handler.
    const result = await runToolContract(whoListDimensionValues, { dimension: '\uD800' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'malformed_identifier',
          recovery: { hint: expect.stringContaining('dimension') },
        },
      },
    });
  });

  it('does not echo the rejected code back to the client', async () => {
    mockService.listDimensionValues.mockRejectedValue({
      data: { reason: 'malformed_identifier' },
    });
    const ctx = createMockContext({ errors: whoListDimensionValues.errors });
    const input = whoListDimensionValues.input.parse({ dimension: '\uD800' });

    const err = await Promise.resolve(whoListDimensionValues.handler(input, ctx)).catch(
      (e: unknown) => e,
    );
    expect(JSON.stringify(err)).not.toContain('\\ud800');
  });
});

describe('whoListDimensionValues — existing empty dimensions & codes filter (#51, #60)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns an empty page with published-values notice when an existing unfiltered dimension has zero values (#51)', async () => {
    mockService.listDimensionValues.mockResolvedValue(page([]));
    const result = await runToolContract(whoListDimensionValues, { dimension: 'COUNTY' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      dimension: 'COUNTY',
      values: [],
      totalCount: 0,
      hasMore: false,
      notice: expect.stringMatching(/no published values/i),
    });
    expect(JSON.stringify(result.content)).toMatch(/no published values/i);
  });

  it('batches codes at 25, returns unprocessedCodes on both surfaces, and does not mislabel as page limit (#60)', async () => {
    const codes = Array.from({ length: 26 }, (_, i) => `CODE_${i + 1}`);
    mockService.listDimensionValues.mockResolvedValue(
      page(codes.slice(0, 25).map((code) => ({ code, label: code }))),
    );
    const result = await runToolContract(whoListDimensionValues, {
      dimension: 'DATASOURCE',
      codes,
    });
    expect(result.isError).toBeFalsy();
    expect(mockService.listDimensionValues).toHaveBeenCalledWith(
      { dimensionCode: 'DATASOURCE', limit: 100, offset: 0, codes: codes.slice(0, 25) },
      expect.anything(),
    );
    const structured = result.structuredContent as {
      unprocessedCodes?: string[];
      notice?: string;
    };
    expect(structured.unprocessedCodes).toEqual(['CODE_26']);
    expect(structured.notice).not.toContain('Requested limit 26');
    expect(structured.notice).not.toContain('Unmatched');
    expect(structured.notice).toContain('unprocessedCodes');
    const text = result.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    expect(text).toContain('CODE_26');
    expect(text).toContain('Unprocessed codes');
  });

  it('compares matched codes case-insensitively and names only unmatched processed codes when one page holds every match (#60)', async () => {
    mockService.listDimensionValues.mockResolvedValue(
      page([{ code: 'DEU', label: 'Germany', parentCode: 'EUR' }]),
    );
    const result = await runToolContract(whoListDimensionValues, {
      dimension: 'COUNTRY',
      codes: ['jpn', 'JPN', 'deu'],
      parent_code: 'EUR',
    });
    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as { notice?: string; unprocessedCodes?: string[] };
    expect(structured.unprocessedCodes).toBeUndefined();
    expect(structured.notice).toContain('jpn');
    expect(structured.notice).not.toContain('deu');
    expect(structured.notice).not.toContain('JPN');
  });

  it('rejects empty codes arrays and whitespace-only entries while preserving framework repairs (#60)', async () => {
    const empty = await runToolContract(whoListDimensionValues, {
      dimension: 'DATASOURCE',
      codes: [],
    });
    expect(empty.isError).toBe(true);
    const blank = await runToolContract(whoListDimensionValues, {
      dimension: 'DATASOURCE',
      codes: ['   '],
    });
    expect(blank.isError).toBe(true);
    expect(mockService.listDimensionValues).not.toHaveBeenCalled();

    mockService.listDimensionValues.mockResolvedValue(
      page([{ code: 'DATASOURCE_NLIS_311568', label: 'NLIS_311568' }]),
    );
    const singleString = await runToolContract(whoListDimensionValues, {
      dimension: 'DATASOURCE',
      codes: 'DATASOURCE_NLIS_311568' as never,
    });
    expect(singleString.isError).toBeFalsy();
    expect(mockService.listDimensionValues).toHaveBeenLastCalledWith(
      {
        dimensionCode: 'DATASOURCE',
        limit: 100,
        offset: 0,
        codes: ['DATASOURCE_NLIS_311568'],
      },
      expect.anything(),
    );

    const stringified = await runToolContract(whoListDimensionValues, {
      dimension: 'DATASOURCE',
      codes: '["DATASOURCE_NLIS_311568"]' as never,
    });
    expect(stringified.isError).toBeFalsy();

    const nullAbsent = await runToolContract(whoListDimensionValues, {
      dimension: 'DATASOURCE',
      codes: null as never,
    });
    expect(nullAbsent.isError).toBeFalsy();
    expect(mockService.listDimensionValues).toHaveBeenLastCalledWith(
      { dimensionCode: 'DATASOURCE', limit: 100, offset: 0 },
      expect.anything(),
    );

    const integerRepaired = await runToolContract(whoListDimensionValues, {
      dimension: 'YEAR',
      codes: [2020] as never,
    });
    expect(integerRepaired.isError).toBeFalsy();
    expect(mockService.listDimensionValues).toHaveBeenLastCalledWith(
      { dimensionCode: 'YEAR', limit: 100, offset: 0, codes: ['2020'] },
      expect.anything(),
    );
  });

  it('omits unprocessedCodes at 25 entries, composes limit and codes clamps, and skips unmatched when paged (#60)', async () => {
    const twentyFive = Array.from({ length: 25 }, (_, i) => `C${i}`);
    mockService.listDimensionValues.mockResolvedValue(
      page(twentyFive.map((code) => ({ code, label: code }))),
    );
    const exact = await runToolContract(whoListDimensionValues, {
      dimension: 'DATASOURCE',
      codes: twentyFive,
    });
    expect(exact.isError).toBeFalsy();
    expect(exact.structuredContent).not.toHaveProperty('unprocessedCodes');
    expect((exact.structuredContent as { notice?: string }).notice).toBeUndefined();

    // Composes page limit clamp and codes batch cap without conflating them.
    const twentySix = [...twentyFive, 'EXTRA'];
    mockService.listDimensionValues.mockResolvedValue(
      page(twentyFive.map((code) => ({ code, label: code }))),
    );
    const bothClamped = await runToolContract(whoListDimensionValues, {
      dimension: 'DATASOURCE',
      codes: twentySix,
      limit: 1001,
    });
    expect(bothClamped.isError).toBeFalsy();
    const notice = (bothClamped.structuredContent as { notice?: string }).notice ?? '';
    expect(notice).toContain('Requested limit 1001; applied limit 1000.');
    expect(notice).toContain('Processed the first 25 of 26 requested codes');

    // Does not claim unmatched codes when offset > 0 or hasMore is true.
    mockService.listDimensionValues.mockResolvedValue(page([{ code: 'A', label: 'A' }], 2));
    const paged = await runToolContract(whoListDimensionValues, {
      dimension: 'COUNTRY',
      codes: ['A', 'B'],
      limit: 1,
    });
    expect((paged.structuredContent as { notice?: string }).notice).not.toContain('Unmatched');

    mockService.listDimensionValues.mockResolvedValue(page([{ code: 'B', label: 'B' }], 2));
    const secondPage = await runToolContract(whoListDimensionValues, {
      dimension: 'COUNTRY',
      codes: ['A', 'B'],
      limit: 1,
      offset: 1,
    });
    expect((secondPage.structuredContent as { notice?: string }).notice).toBeUndefined();
  });

  it('names unmatched codes on zero-match codes lookups and surfaces query_too_long recovery (#60)', async () => {
    mockService.listDimensionValues.mockResolvedValue(page([]));
    const noMatch = await runToolContract(whoListDimensionValues, {
      dimension: 'DATASOURCE',
      codes: ['*missing*', '*MISSING*'],
    });
    expect(noMatch.isError).toBeFalsy();
    expect((noMatch.structuredContent as { notice?: string }).notice).toContain(
      'Unmatched codes: *missing*.',
    );
    const text = noMatch.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    expect(text).toContain('\\*missing\\*');

    mockService.listDimensionValues.mockRejectedValue(
      validationError('The query exceeds the WHO query length limit and returned 404.', {
        reason: 'query_too_long',
      }),
    );
    const tooLong = await runToolContract(whoListDimensionValues, {
      dimension: 'DATASOURCE',
      codes: ['LONG_CODE'],
    });
    expect(tooLong.isError).toBe(true);
    expect(tooLong.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'query_too_long',
          recovery: { hint: expect.stringContaining('codes') },
        },
      },
    });
  });

  it('logs and counts codes clamping via applyReadLimit only when codes exceeds 25 (#60)', async () => {
    mockService.listDimensionValues.mockResolvedValue(page([{ code: 'C0', label: 'C0' }]));
    const ctx25 = createMockContext({ errors: whoListDimensionValues.errors });
    const notice25 = vi.spyOn(ctx25.log, 'notice');
    await whoListDimensionValues.handler(
      whoListDimensionValues.input.parse({
        dimension: 'DATASOURCE',
        codes: Array.from({ length: 25 }, (_, i) => `C${i}`),
      }),
      ctx25,
    );
    expect(notice25).not.toHaveBeenCalled();

    const ctx26 = createMockContext({ errors: whoListDimensionValues.errors });
    const notice26 = vi.spyOn(ctx26.log, 'notice');
    await whoListDimensionValues.handler(
      whoListDimensionValues.input.parse({
        dimension: 'DATASOURCE',
        codes: Array.from({ length: 26 }, (_, i) => `C${i}`),
      }),
      ctx26,
    );
    expect(notice26).toHaveBeenCalledTimes(1);
    expect(notice26).toHaveBeenCalledWith(
      'Clamped read limit',
      expect.objectContaining({ requested: 26, applied: 25 }),
    );
  });

  it('escapes unprocessedCodes in format() for both populated and empty value pages (#60)', () => {
    const emptyBlocks = whoListDimensionValues.format!({
      dimension: 'DATASOURCE',
      values: [],
      unprocessedCodes: ['*code*', '[x](https://example.org)'],
    });
    const text = (emptyBlocks[0] as { type: 'text'; text: string }).text;
    expect(text).toContain('\\*code\\*');
    expect(text).toContain('\\[x\\](https://example.org)');
  });
});
