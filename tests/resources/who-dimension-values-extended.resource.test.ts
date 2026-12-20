/**
 * @fileoverview Extended tests for the who://dimension/{dimensionCode}/values resource:
 * security and edge case assertions.
 * @module tests/resources/who-dimension-values-extended.resource.test
 */

import { notFound } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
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

describe('whoDimensionValuesResource — edge cases', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('propagates service rejection as thrown error', async () => {
    mockService.listDimensionValues.mockRejectedValue(new Error('GHO API timeout'));
    const ctx = createMockContext();
    const params = whoDimensionValuesResource.params!.parse({ dimensionCode: 'COUNTRY' });
    await expect(whoDimensionValuesResource.handler(params, ctx)).rejects.toThrow(
      'GHO API timeout',
    );
  });

  it('echoes dimensionCode into result.dimension field', async () => {
    mockService.listDimensionValues.mockResolvedValue(
      page([{ code: 'SEX_BTSX', label: 'Both sexes' }]),
    );
    const ctx = createMockContext();
    const params = whoDimensionValuesResource.params!.parse({ dimensionCode: 'SEX' });
    const result = await whoDimensionValuesResource.handler(params, ctx);
    expect(result.dimension).toBe('SEX');
  });

  it('returns all parent fields when upstream includes them', async () => {
    mockService.listDimensionValues.mockResolvedValue(
      page([
        {
          code: 'JPN',
          label: 'Japan',
          parentCode: 'WPR',
          parentLabel: 'Western Pacific',
          parentDimension: 'REGION',
        },
      ]),
    );
    const ctx = createMockContext();
    const params = whoDimensionValuesResource.params!.parse({ dimensionCode: 'COUNTRY' });
    const result = await whoDimensionValuesResource.handler(params, ctx);
    expect(result.values[0]).toMatchObject({
      code: 'JPN',
      label: 'Japan',
      parentCode: 'WPR',
      parentLabel: 'Western Pacific',
      parentDimension: 'REGION',
    });
  });
});

describe('whoDimensionValuesPageResource — input validation', () => {
  it('rejects a non-numeric limit', () => {
    expect(() =>
      whoDimensionValuesPageResource.params!.parse({
        dimensionCode: 'COUNTRY',
        limit: 'many',
        offset: '0',
      }),
    ).toThrow();
  });

  it('rejects a negative offset', () => {
    expect(() =>
      whoDimensionValuesPageResource.params!.parse({
        dimensionCode: 'COUNTRY',
        limit: '10',
        offset: '-1',
      }),
    ).toThrow();
  });

  it.each(['1000', '1001'])('advances by actual rows for limit %s', async (limit) => {
    mockService.listDimensionValues.mockResolvedValue(page([{ code: 'A', label: 'A' }], 2000));
    const ctx = createMockContext();
    const params = whoDimensionValuesPageResource.params!.parse({
      dimensionCode: 'DATASOURCE',
      limit,
      offset: '2',
    });
    const result = await whoDimensionValuesPageResource.handler(params, ctx);
    expect(mockService.listDimensionValues).toHaveBeenLastCalledWith(
      { dimensionCode: 'DATASOURCE', limit: 1000, offset: 2 },
      ctx,
    );
    const prefix = limit === '1001' ? 'Requested limit 1001; applied limit 1000. ' : '';
    expect(result).toMatchObject({
      nextOffset: 3,
      notice: `${prefix}Showing 1 of 2000 values (offset 2). Read who://dimension/DATASOURCE/values?limit=1000&offset=3 for the next page.`,
    });
  });

  it('accepts a limit above the ceiling for bounded processing', () => {
    expect(() =>
      whoDimensionValuesPageResource.params!.parse({
        dimensionCode: 'COUNTRY',
        limit: '1001',
        offset: '0',
      }),
    ).not.toThrow();
  });
});

describe('whoDimensionValuesResource — security', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not leak env vars or secrets in not-found error', async () => {
    mockService.listDimensionValues.mockRejectedValue(
      notFound(
        'Dimension "NOTEXIST" not found in the GHO catalog. Use who_list_dimensions to discover valid dimension type codes.',
        { reason: 'dimension_not_found' },
      ),
    );
    const ctx = createMockContext();
    const params = whoDimensionValuesResource.params!.parse({ dimensionCode: 'NOTEXIST' });
    let caughtError: unknown;
    try {
      await whoDimensionValuesResource.handler(params, ctx);
    } catch (err) {
      caughtError = err;
    }
    expect(caughtError).toBeDefined();
    const errStr = JSON.stringify(caughtError);
    expect(errStr).not.toMatch(/process\.env|API_KEY|SECRET|password/i);
  });

  it('handles injection attempt in dimensionCode without crashing', async () => {
    const injectionCode = "'; DROP TABLE dim; --";
    mockService.listDimensionValues.mockResolvedValue(
      page([{ code: 'SAFE', label: 'Safe Value' }]),
    );
    const ctx = createMockContext();
    const params = whoDimensionValuesResource.params!.parse({ dimensionCode: injectionCode });
    const result = await whoDimensionValuesResource.handler(params, ctx);
    for (const v of result.values) {
      expect(v.code).not.toContain('DROP TABLE');
    }
  });

  it('handles unicode dimensionCode without throwing', async () => {
    mockService.listDimensionValues.mockResolvedValue(
      page([{ code: 'AFR', label: 'Région africaine' }]),
    );
    const ctx = createMockContext();
    const params = whoDimensionValuesResource.params!.parse({ dimensionCode: 'RÉGION' });
    const result = await whoDimensionValuesResource.handler(params, ctx);
    expect(result.values).toHaveLength(1);
  });
});
