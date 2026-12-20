/**
 * @fileoverview Tool-contract coverage for who_list_dimension_values — paging, the
 * parent_code filter, and the split between an unknown dimension and a filter that
 * matched nothing (the upstream answers both with HTTP 200 and an empty array).
 * @module tests/integration/who-list-dimension-values.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { toolContractSuite } from '@cyanheads/mcp-ts-core/testing/vitest';
import { describe, expect, it } from 'vitest';
import {
  whoDimensionValuesByParentResource,
  whoDimensionValuesPageResource,
  whoDimensionValuesResource,
} from '@/mcp-server/resources/definitions/who-dimension-values.resource.js';
import { whoListDimensionValues } from '@/mcp-server/tools/definitions/who-list-dimension-values.tool.js';
import { BASE, odata, useGhoUpstream } from './gho-upstream.js';

const COUNTRIES = [
  {
    Code: 'DEU',
    Title: 'Germany',
    ParentCode: 'EUR',
    ParentTitle: 'Europe',
    ParentDimension: 'REGION',
  },
  {
    Code: 'JPN',
    Title: 'Japan',
    ParentCode: 'WPR',
    ParentTitle: 'Western Pacific',
    ParentDimension: 'REGION',
  },
  {
    Code: 'USA',
    Title: 'United States of America',
    ParentCode: 'AMR',
    ParentTitle: 'Americas',
    ParentDimension: 'REGION',
  },
];

const DATASOURCES = [
  {
    Code: 'DATASOURCE_NLIS_311568',
    Title: 'NLIS_311568',
    ParentCode: null,
    ParentTitle: null,
    ParentDimension: null,
  },
  {
    Code: 'DATASOURCE_NLIS_312831',
    Title: 'NLIS_312831',
    ParentCode: null,
    ParentTitle: null,
    ParentDimension: null,
  },
];

const GHO_ENTITIES = [
  {
    Code: 'GB_XPD_RSDV',
    Title: 'Research and development (R&amp;D) expenditure as a proportion of GDP',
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
    Code: 'HTML_TAG',
    Title: 'Label with &lt;b&gt;bold&lt;/b&gt; and &amp;lt;once&amp;gt;',
  },
];

const KNOWN_DIMENSIONS = new Set(['COUNTRY', 'SEX', 'COUNTY', 'DATASOURCE', 'GHO']);

/** Total values upstream reports for COUNTRY, so a first page still has more behind it. */
const TOTAL = 194;

const upstream = useGhoUpstream({
  match: (request) => request.url.startsWith(`${BASE}/DIMENSION/`),
  respond: (request) => {
    const url = new URL(request.url);
    if (url.search.length - 1 > 2048) return new Response('Not Found', { status: 404 });
    if (!url.pathname.endsWith('/DimensionValues')) {
      const dim = decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
      return KNOWN_DIMENSIONS.has(dim)
        ? Response.json({ Code: dim, Title: dim })
        : new Response('Not Found', { status: 404 });
    }
    const dimension = decodeURIComponent(url.pathname.split('/').at(-2) ?? '');
    if (dimension === 'GHO') return odata(GHO_ENTITIES, GHO_ENTITIES.length);
    if (dimension === 'COUNTY') return odata([], 0);
    if (dimension === 'DATASOURCE') {
      const filter = url.searchParams.get('$filter') ?? '';
      const matched = DATASOURCES.filter((d) =>
        filter.toLowerCase().includes(`'${d.Code.toLowerCase()}'`),
      );
      return odata(matched, matched.length);
    }
    if (dimension !== 'COUNTRY') return odata([], 0);
    const filter = url.searchParams.get('$filter');
    if (filter?.includes('Code in') || filter?.includes('Code eq')) {
      const matched = COUNTRIES.filter((c) => {
        const codeHit = filter.toLowerCase().includes(`'${c.Code.toLowerCase()}'`);
        const parentHit =
          !filter.includes('ParentCode eq') || filter.includes(`ParentCode eq '${c.ParentCode}'`);
        return codeHit && parentHit;
      });
      return odata(matched, matched.length);
    }
    // Only EUR is stocked; any other parent filter is a filter that matched nothing.
    if (filter && !filter.includes("'EUR'")) return odata([], 0);
    const skip = Number(url.searchParams.get('$skip'));
    return odata(skip >= TOTAL ? [] : COUNTRIES.slice(1), TOTAL);
  },
});

/** Query params of the request the service just emitted. */
const lastQuery = (): URLSearchParams =>
  new URL(
    upstream.calls
      .filter((call) => new URL(call.request.url).pathname.endsWith('/DimensionValues'))
      .at(-1)!.request.url,
  ).searchParams;

toolContractSuite(whoListDimensionValues, {
  success: [
    {
      name: 'returns a first page of values in a stable order',
      input: { dimension: 'COUNTRY' },
      expected: {
        dimension: 'COUNTRY',
        values: [
          {
            code: 'JPN',
            label: 'Japan',
            parentCode: 'WPR',
            parentLabel: 'Western Pacific',
            parentDimension: 'REGION',
          },
          {
            code: 'USA',
            label: 'United States of America',
            parentCode: 'AMR',
            parentLabel: 'Americas',
            parentDimension: 'REGION',
          },
        ],
      },
      assert: (result) => {
        const query = lastQuery();
        expect(query.get('$orderby')).toBe('Code');
        expect(query.get('$top')).toBe('100');
        expect(query.get('$skip')).toBe('0');
        expect(query.get('$filter')).toBeNull();
        expect(result.structuredContent).toMatchObject({
          totalCount: TOTAL,
          offset: 0,
          hasMore: true,
          nextOffset: 2,
        });
        expect(JSON.stringify(result.content)).toContain('raise the limit');
      },
    },
    {
      name: 'combines clamping and continuation without suggesting a larger limit',
      input: { dimension: 'COUNTRY', limit: 1001, offset: 5 },
      assert: (result) => {
        expect(lastQuery().get('$top')).toBe('1000');
        const notice =
          'Requested limit 1001; applied limit 1000. Showing 2 of 194 values (offset 5). Request offset 7 for the next page or narrow the results with parent_code.';
        expect(result.structuredContent).toMatchObject({ nextOffset: 7, notice });
        expect(JSON.stringify(result.content)).toContain(notice);
      },
    },
    {
      name: 'narrows to a parent code and emits the ParentCode filter',
      input: { dimension: 'COUNTRY', parent_code: 'EUR', limit: 50, offset: 100 },
      assert: () => {
        const query = lastQuery();
        expect(query.get('$filter')).toBe("ParentCode eq 'EUR'");
        expect(query.get('$top')).toBe('50');
        expect(query.get('$skip')).toBe('100');
      },
    },
    {
      name: 'reports a parent filter that matched nothing as an empty page, not a missing dimension',
      input: { dimension: 'COUNTRY', parent_code: 'ZZZ' },
      expected: { dimension: 'COUNTRY', values: [] },
      assert: (result) => {
        expect(lastQuery().get('$filter')).toBe("ParentCode eq 'ZZZ'");
        expect((result.structuredContent as { notice?: string }).notice).toContain(
          'The dimension exists; the filter matched nothing.',
        );
      },
    },
    {
      name: 'returns an empty page with published-values notice for an existing empty dimension (#51)',
      input: { dimension: 'COUNTY' },
      expected: { dimension: 'COUNTY', values: [] },
      assert: (result) => {
        expect(result.structuredContent).toMatchObject({
          totalCount: 0,
          hasMore: false,
          notice: expect.stringMatching(/no published values/i),
        });
      },
    },
    {
      name: 'decodes HTML entities once on both surfaces and escapes decoded markup in content[] (#53)',
      input: { dimension: 'GHO' },
      assert: (result) => {
        const structured = result.structuredContent as {
          values: { code: string; label: string }[];
        };
        expect(structured.values).toEqual([
          {
            code: 'GB_XPD_RSDV',
            label: 'Research and development (R&D) expenditure as a proportion of GDP',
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
            code: 'HTML_TAG',
            label: 'Label with <b>bold</b> and &lt;once&gt;',
          },
        ]);
        const text = result.content
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('\n');
        expect(text).toContain('R&D');
        expect(text).toContain('kg/m²');
        expect(text).toContain('≥');
        expect(text).toContain('\\<b>bold\\</b>');
        expect(text).not.toContain('&amp;');
        expect(text).not.toContain('&#xb2;');
      },
    },
    {
      name: 'resolves exact codes case-insensitively and combines codes with parent_code (#60)',
      input: { dimension: 'COUNTRY', codes: ['JPN', 'deu'], parent_code: 'EUR' },
      expected: {
        dimension: 'COUNTRY',
        values: [
          {
            code: 'DEU',
            label: 'Germany',
            parentCode: 'EUR',
            parentLabel: 'Europe',
            parentDimension: 'REGION',
          },
        ],
      },
      assert: (result) => {
        expect(lastQuery().get('$filter')).toBe("ParentCode eq 'EUR' and Code in ('JPN','deu')");
        const notice = (result.structuredContent as { notice?: string }).notice ?? '';
        expect(notice).toContain('JPN');
        expect(notice).not.toContain('deu');
      },
    },
    {
      name: 'resolves lowercase DATASOURCE code without reporting it unmatched (#60)',
      input: { dimension: 'DATASOURCE', codes: ['datasource_nlis_311568'] },
      expected: {
        dimension: 'DATASOURCE',
        values: [{ code: 'DATASOURCE_NLIS_311568', label: 'NLIS_311568' }],
      },
      assert: (result) => {
        expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
      },
    },
    {
      name: 'returns an empty page rather than an error when the offset runs past the end',
      input: { dimension: 'COUNTRY', offset: 500 },
      expected: { dimension: 'COUNTRY', values: [] },
      assert: (result) => {
        expect((result.structuredContent as { notice?: string }).notice).toContain('500');
      },
    },
  ],
  errors: [
    {
      name: 'rejects an unknown dimension even with a parent filter',
      input: { dimension: 'NOTADIMENSION', parent_code: 'EUR' },
      code: JsonRpcErrorCode.NotFound,
      reason: 'dimension_not_found',
    },
    {
      name: 'reports an unfiltered dimension lookup that returned nothing at all',
      input: { dimension: 'NOTADIMENSION' },
      code: JsonRpcErrorCode.NotFound,
      reason: 'dimension_not_found',
    },
    {
      name: 'rejects an unknown dimension when codes is provided (#51, #60)',
      input: { dimension: 'NOTADIMENSION', codes: ['A'] },
      code: JsonRpcErrorCode.NotFound,
      reason: 'dimension_not_found',
    },
    {
      name: 'maps oversized codes queries returning 404 to query_too_long (#60)',
      input: {
        dimension: 'DATASOURCE',
        codes: Array.from({ length: 25 }, (_, i) => `LONG_${i}_${'X'.repeat(90)}`),
      },
      code: JsonRpcErrorCode.ValidationError,
      reason: 'query_too_long',
    },
  ],
});

describe('who://dimension resources — real service integration (#51, #52, #53)', () => {
  it('returns empty page for COUNTY and not-found with who_list_dimensions guidance for NOT_REAL across all three URIs', async () => {
    for (const read of [
      () => whoDimensionValuesResource.handler({ dimensionCode: 'COUNTY' }, createMockContext()),
      () =>
        whoDimensionValuesPageResource.handler(
          { dimensionCode: 'COUNTY', limit: 1, offset: 0 },
          createMockContext(),
        ),
      () =>
        whoDimensionValuesByParentResource.handler(
          { dimensionCode: 'COUNTY', limit: 1, offset: 0, parentCode: 'EUR' },
          createMockContext(),
        ),
    ]) {
      const result = await read();
      expect(result).toMatchObject({ dimension: 'COUNTY', values: [], totalCount: 0 });
    }

    for (const read of [
      () => whoDimensionValuesResource.handler({ dimensionCode: 'NOT_REAL' }, createMockContext()),
      () =>
        whoDimensionValuesPageResource.handler(
          { dimensionCode: 'NOT_REAL', limit: 1, offset: 0 },
          createMockContext(),
        ),
      () =>
        whoDimensionValuesByParentResource.handler(
          { dimensionCode: 'NOT_REAL', limit: 1, offset: 0, parentCode: 'EUR' },
          createMockContext(),
        ),
    ]) {
      await expect(read()).rejects.toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        message: expect.stringContaining('who_list_dimensions'),
        data: {
          reason: 'dimension_not_found',
          recovery: { hint: expect.stringContaining('who_list_dimensions') },
        },
      });
    }
  });

  it('returns decoded HTML entity labels and working continuation URIs through the resources (#52, #53)', async () => {
    const gho = await whoDimensionValuesResource.handler(
      { dimensionCode: 'GHO' },
      createMockContext(),
    );
    expect(gho.values.map((v) => v.label)).toEqual([
      'Research and development (R&D) expenditure as a proportion of GDP',
      'Mean BMI (kg/m²) (crude estimate)',
      'Adults aged ≥ 20 years who are obese (%)',
      'Label with <b>bold</b> and &lt;once&gt;',
    ]);

    const countryPage = await whoDimensionValuesResource.handler(
      { dimensionCode: 'COUNTRY' },
      createMockContext(),
    );
    expect(countryPage.notice).toContain('who://dimension/COUNTRY/values?limit=100&offset=2');
  });
});
