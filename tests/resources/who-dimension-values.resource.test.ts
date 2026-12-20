/**
 * @fileoverview Tests for the who://dimension/{dimensionCode}/values resource family.
 * @module tests/resources/who-dimension-values.resource.test
 */

import { notFound, validationError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  whoDimensionValuesByParentResource,
  whoDimensionValuesPageResource,
  whoDimensionValuesResource,
} from '@/mcp-server/resources/definitions/who-dimension-values.resource.js';
import * as ghoServiceModule from '@/services/gho/gho-service.js';

const mockService = {
  listDimensionValues: vi.fn(),
};

vi.spyOn(ghoServiceModule, 'getGhoService').mockReturnValue(mockService as never);

/** The service returns one page plus the unpaged total. */
const page = <T>(values: T[], total = values.length) => ({ values, total });

describe('whoDimensionValuesResource', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns values for a known dimension', async () => {
    mockService.listDimensionValues.mockResolvedValue(
      page([
        { code: 'SEX_BTSX', label: 'Both sexes' },
        { code: 'SEX_FMLE', label: 'Female' },
        { code: 'SEX_MLE', label: 'Male' },
      ]),
    );
    const ctx = createMockContext();
    const params = whoDimensionValuesResource.params!.parse({ dimensionCode: 'SEX' });
    const result = await whoDimensionValuesResource.handler(params, ctx);
    expect(result.dimension).toBe('SEX');
    expect(result.values).toHaveLength(3);
    expect(result.values[0]).toMatchObject({ code: 'SEX_BTSX', label: 'Both sexes' });
    expect(result.totalCount).toBe(3);
    expect(result.offset).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.nextOffset).toBeUndefined();
    expect(result.notice).toBeUndefined();
  });

  it('caps the bare URI at a default page rather than returning everything', async () => {
    mockService.listDimensionValues.mockResolvedValue(page([{ code: 'ABW', label: 'Aruba' }], 234));
    const ctx = createMockContext();
    const params = whoDimensionValuesResource.params!.parse({ dimensionCode: 'COUNTRY' });
    const result = await whoDimensionValuesResource.handler(params, ctx);

    expect(mockService.listDimensionValues).toHaveBeenCalledWith(
      { dimensionCode: 'COUNTRY', limit: 100, offset: 0 },
      expect.anything(),
    );
    expect(result.totalCount).toBe(234);
    expect(result.hasMore).toBe(true);
    expect(result.nextOffset).toBe(1);
    expect(result.notice).toContain('who://dimension/COUNTRY/values?limit=100&offset=1');
  });

  it('propagates not found with who_list_dimensions guidance for unknown dimension code', async () => {
    const error = notFound(
      'Dimension "NOTEXIST" not found in the GHO catalog. Use who_list_dimensions to discover valid dimension type codes.',
      {
        reason: 'dimension_not_found',
        recovery: {
          hint: 'Use who_list_dimensions to discover valid dimension type codes and retry with a correct code.',
        },
      },
    );
    mockService.listDimensionValues.mockRejectedValue(error);
    const ctx = createMockContext();
    const params = whoDimensionValuesResource.params!.parse({ dimensionCode: 'NOTEXIST' });
    await expect(whoDimensionValuesResource.handler(params, ctx)).rejects.toBe(error);
  });

  it('returns sparse values without parent fields', async () => {
    mockService.listDimensionValues.mockResolvedValue(
      page([{ code: 'AFR', label: 'African Region' }]),
    );
    const ctx = createMockContext();
    const params = whoDimensionValuesResource.params!.parse({ dimensionCode: 'REGION' });
    const result = await whoDimensionValuesResource.handler(params, ctx);
    expect(result.values[0]).toMatchObject({ code: 'AFR', label: 'African Region' });
    expect(result.values[0]?.parentCode).toBeUndefined();
  });
});

describe('whoDimensionValuesPageResource', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('coerces limit and offset out of the URI query string', async () => {
    mockService.listDimensionValues.mockResolvedValue(
      page([{ code: 'AGO', label: 'Angola' }], 234),
    );
    const ctx = createMockContext();
    // URI template variables always arrive as strings.
    const params = whoDimensionValuesPageResource.params!.parse({
      dimensionCode: 'COUNTRY',
      limit: '1',
      offset: '2',
    });
    const result = await whoDimensionValuesPageResource.handler(params, ctx);

    expect(mockService.listDimensionValues).toHaveBeenCalledWith(
      { dimensionCode: 'COUNTRY', limit: 1, offset: 2 },
      expect.anything(),
    );
    expect(result.offset).toBe(2);
    expect(result.hasMore).toBe(true);
    expect(result.nextOffset).toBe(3);
  });

  it('returns an empty page when the offset lands exactly on the total', async () => {
    mockService.listDimensionValues.mockResolvedValue(page([], 234));
    const ctx = createMockContext();
    const params = whoDimensionValuesPageResource.params!.parse({
      dimensionCode: 'COUNTRY',
      limit: '100',
      offset: '234',
    });
    const result = await whoDimensionValuesPageResource.handler(params, ctx);

    // The bound is `offset >= total`, and a past-the-end page is not a not-found.
    expect(result.values).toEqual([]);
    expect(result.hasMore).toBe(false);
    expect(result.nextOffset).toBeUndefined();
    expect(result.notice).toContain('last reachable offset is 233');
  });

  it('returns an empty page when the offset runs past the total', async () => {
    mockService.listDimensionValues.mockResolvedValue(page([], 234));
    const ctx = createMockContext();
    const params = whoDimensionValuesPageResource.params!.parse({
      dimensionCode: 'COUNTRY',
      limit: '100',
      offset: '900',
    });
    const result = await whoDimensionValuesPageResource.handler(params, ctx);
    expect(result.values).toEqual([]);
    expect(result.notice).toContain('last reachable offset is 233');
  });

  it('propagates not found with who_list_dimensions guidance when the service rejects an unknown paged dimension', async () => {
    const error = notFound(
      'Dimension "NOTEXIST" not found in the GHO catalog. Use who_list_dimensions to discover valid dimension type codes.',
      {
        reason: 'dimension_not_found',
        recovery: { hint: 'Use who_list_dimensions to discover valid codes.' },
      },
    );
    mockService.listDimensionValues.mockRejectedValue(error);
    const ctx = createMockContext();
    const params = whoDimensionValuesPageResource.params!.parse({
      dimensionCode: 'NOTEXIST',
      limit: '100',
      offset: '0',
    });
    await expect(whoDimensionValuesPageResource.handler(params, ctx)).rejects.toBe(error);
  });
});

describe('whoDimensionValuesByParentResource', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('forwards parentCode as a filter', async () => {
    mockService.listDimensionValues.mockResolvedValue(
      page([{ code: 'ALB', label: 'Albania', parentCode: 'EUR' }], 58),
    );
    const ctx = createMockContext();
    const params = whoDimensionValuesByParentResource.params!.parse({
      dimensionCode: 'COUNTRY',
      limit: '100',
      offset: '0',
      parentCode: 'EUR',
    });
    const result = await whoDimensionValuesByParentResource.handler(params, ctx);

    expect(mockService.listDimensionValues).toHaveBeenCalledWith(
      { dimensionCode: 'COUNTRY', limit: 100, offset: 0, parentCode: 'EUR' },
      expect.anything(),
    );
    expect(result.totalCount).toBe(58);
    expect(result.values[0]?.parentCode).toBe('EUR');
  });

  it('returns an empty page when the parent filter matches nothing', async () => {
    // A filtered empty success means the service verified the dimension exists.
    mockService.listDimensionValues.mockResolvedValue(page([]));
    const ctx = createMockContext();
    const params = whoDimensionValuesByParentResource.params!.parse({
      dimensionCode: 'COUNTRY',
      limit: '100',
      offset: '0',
      parentCode: 'NOSUCHREGION',
    });
    const result = await whoDimensionValuesByParentResource.handler(params, ctx);

    expect(result.values).toEqual([]);
    expect(result.totalCount).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.notice).toContain('NOSUCHREGION');
  });

  it('propagates a filtered dimension miss and recovery without producing an existence notice', async () => {
    const error = notFound('Dimension not found', {
      reason: 'dimension_not_found',
      recovery: { hint: 'Use who_list_dimensions to discover valid codes.' },
    });
    mockService.listDimensionValues.mockRejectedValue(error);
    await expect(
      whoDimensionValuesByParentResource.handler(
        { dimensionCode: 'NOT_REAL', limit: 2, offset: 0, parentCode: 'EUR' },
        createMockContext(),
      ),
    ).rejects.toBe(error);
  });
});

describe('who dimension-values URI templates', () => {
  it('registers one template per URI shape, leaving the bare URI query-free', () => {
    // The SDK's RFC 6570 matcher compiles every query variable into a required,
    // order-sensitive capture group, so a single template with optional variables
    // would stop matching the bare URI. Each shape is registered on its own, and the
    // bare one must stay free of query expressions or existing readers break.
    expect(whoDimensionValuesResource.uriTemplate).toBe('who://dimension/{dimensionCode}/values');
    expect(whoDimensionValuesPageResource.uriTemplate).toBe(
      'who://dimension/{dimensionCode}/values{?limit,offset}',
    );
    expect(whoDimensionValuesByParentResource.uriTemplate).toBe(
      'who://dimension/{dimensionCode}/values{?limit,offset,parentCode}',
    );
  });

  it('gives each template a distinct registration name', () => {
    const names = [
      whoDimensionValuesResource.name,
      whoDimensionValuesPageResource.name,
      whoDimensionValuesByParentResource.name,
    ];
    expect(new Set(names).size).toBe(3);
  });
});

describe('who://dimension resources — malformed dimension code (#18)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /**
   * The URI template variable reaches the same URL path segment the tool's `dimension`
   * input does, so the resource shapes need the same fail-fast contract. They carry no
   * error contract of their own — the reason and hint the service attaches are what the
   * client reads, so this asserts they survive the resource handler untouched.
   */
  const malformed = () =>
    validationError('Dimension code is not encodable.', {
      reason: 'malformed_identifier',
      field: 'dimensionCode',
      recovery: { hint: 'Supply dimensionCode as text with no unpaired UTF-16 surrogate.' },
    });

  it.each([
    [
      'bare',
      () => whoDimensionValuesResource.handler({ dimensionCode: '\uD800' }, createMockContext()),
    ],
    [
      'paged',
      () =>
        whoDimensionValuesPageResource.handler(
          { dimensionCode: '\uD800', limit: 100, offset: 0 },
          createMockContext(),
        ),
    ],
    [
      'parent-filtered',
      () =>
        whoDimensionValuesByParentResource.handler(
          { dimensionCode: '\uD800', limit: 100, offset: 0, parentCode: 'EUR' },
          createMockContext(),
        ),
    ],
  ])('propagates the declared reason and hint from the %s URI shape', async (_shape, read) => {
    mockService.listDimensionValues.mockRejectedValue(malformed());

    await expect(read()).rejects.toMatchObject({
      data: {
        reason: 'malformed_identifier',
        field: 'dimensionCode',
        recovery: { hint: expect.stringContaining('dimensionCode') },
      },
    });
  });
});

describe('who://dimension resources — empty existing dimensions & continuation URIs (#51, #52)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    [
      'bare',
      () => whoDimensionValuesResource.handler({ dimensionCode: 'COUNTY' }, createMockContext()),
    ],
    [
      'paged',
      () =>
        whoDimensionValuesPageResource.handler(
          { dimensionCode: 'COUNTY', limit: 1, offset: 0 },
          createMockContext(),
        ),
    ],
    [
      'parent-filtered',
      () =>
        whoDimensionValuesByParentResource.handler(
          { dimensionCode: 'COUNTY', limit: 1, offset: 0, parentCode: 'EUR' },
          createMockContext(),
        ),
    ],
  ])(
    'returns an empty page for existing empty dimension COUNTY via %s URI (#51)',
    async (shape, read) => {
      mockService.listDimensionValues.mockResolvedValue(page([]));
      const result = await read();
      expect(result).toMatchObject({
        dimension: 'COUNTY',
        values: [],
        totalCount: 0,
        hasMore: false,
      });
      expect(result.nextOffset).toBeUndefined();
      expect(result.notice).toBeDefined();
      if (shape === 'parent-filtered') {
        expect(result.notice).toContain('parentCode "EUR"');
      } else {
        expect(result.notice).toMatch(/no published values/i);
      }
    },
  );

  it('names the complete paged continuation URI on bare, paged, parent-filtered, and clamped reads (#52)', async () => {
    mockService.listDimensionValues.mockResolvedValueOnce(
      page(
        Array.from({ length: 100 }, (_, i) => ({ code: `C${i}`, label: `Country ${i}` })),
        234,
      ),
    );
    const bare = await whoDimensionValuesResource.handler(
      { dimensionCode: 'COUNTRY' },
      createMockContext(),
    );
    expect(bare.notice).toContain('who://dimension/COUNTRY/values?limit=100&offset=100');

    mockService.listDimensionValues.mockResolvedValueOnce(
      page(
        [
          { code: 'ALB', label: 'Albania' },
          { code: 'AND', label: 'Andorra' },
        ],
        58,
      ),
    );
    const parent = await whoDimensionValuesByParentResource.handler(
      { dimensionCode: 'COUNTRY', limit: 2, offset: 0, parentCode: 'EUR' },
      createMockContext(),
    );
    expect(parent.notice).toContain(
      'who://dimension/COUNTRY/values?limit=2&offset=2&parentCode=EUR',
    );

    mockService.listDimensionValues.mockResolvedValueOnce(
      page([{ code: 'DS1', label: 'DS1' }], 9033),
    );
    const clamped = await whoDimensionValuesPageResource.handler(
      { dimensionCode: 'DATASOURCE', limit: 5000, offset: 0 },
      createMockContext(),
    );
    expect(clamped.notice).toContain('Requested limit 5000; applied limit 1000.');
    expect(clamped.notice).toContain('who://dimension/DATASOURCE/values?limit=1000&offset=1');

    mockService.listDimensionValues.mockResolvedValueOnce(page([{ code: 'ZWE', label: 'ZWE' }], 1));
    const last = await whoDimensionValuesResource.handler(
      { dimensionCode: 'COUNTRY' },
      createMockContext(),
    );
    expect(last.notice).toBeUndefined();
  });

  it('names ?limit={limit}&offset={nextOffset} in the bare resource description (#52)', () => {
    expect(whoDimensionValuesResource.description).toContain('?limit={limit}&offset={nextOffset}');
  });

  it('preserves percent-encoded URI variables without double percent-encoding in next URI (#52)', async () => {
    mockService.listDimensionValues.mockResolvedValue(page([{ code: 'A', label: 'Alpha' }], 10));
    const result = await whoDimensionValuesByParentResource.handler(
      { dimensionCode: 'DIM%20A', limit: 1, offset: 0, parentCode: 'EUR%201' },
      createMockContext(),
    );
    expect(result.notice).toContain(
      'who://dimension/DIM%20A/values?limit=1&offset=1&parentCode=EUR%201',
    );
    expect(result.notice).not.toContain('%2520');
  });
});
