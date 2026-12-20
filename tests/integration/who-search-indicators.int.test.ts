/**
 * @fileoverview Tool-contract coverage for who_search_indicators — in-memory decoded
 * catalog search, caching, paging, exact-code fallback, and the empty-page-versus-no-results
 * split against a stubbed upstream.
 * @module tests/integration/who-search-indicators.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { toolContractSuite } from '@cyanheads/mcp-ts-core/testing/vitest';
import { expect } from 'vitest';
import { whoSearchIndicators } from '@/mcp-server/tools/definitions/who-search-indicators.tool.js';
import { BASE, odata, useGhoUpstream } from './gho-upstream.js';

const EXTRA_LIFE_MATCHES = Array.from({ length: 23 }, (_, i) => ({
  IndicatorCode: `WHOSIS_${String(i + 3).padStart(6, '0')}`,
  IndicatorName: `Life expectancy supplementary metric ${i + 1}`,
}));

const CATALOG = [
  { IndicatorCode: 'COTE_HEALTH', IndicatorName: "Cote d'Ivoire health metric" },
  {
    IndicatorCode: 'GB_XPD_RSDV',
    IndicatorName: 'Research and development (R&amp;D) expenditure as a proportion of GDP',
  },
  { IndicatorCode: 'MDG_0000000026', IndicatorName: 'Prevalence of tuberculosis' },
  {
    IndicatorCode: 'NCDMORT3070',
    IndicatorName:
      'Probability (%) of dying between age 30 and exact age 70 from any of cardiovascular disease, cancer, diabetes, or chronic respiratory disease',
  },
  { IndicatorCode: 'NCD_BMI_18C', IndicatorName: 'BMI < 18.5 (kg/m2) (crude estimate)' },
  { IndicatorCode: 'NCD_BMI_MEANC', IndicatorName: 'Mean BMI (kg/m&#xb2;) (crude estimate)' },
  { IndicatorCode: 'WHS9_95', IndicatorName: 'Total fertility rate (per woman)' },
  { IndicatorCode: 'WHOSIS_000001', IndicatorName: 'Life expectancy at birth (years)' },
  { IndicatorCode: 'WHOSIS_000002', IndicatorName: 'Healthy life expectancy (HALE) at birth' },
  ...EXTRA_LIFE_MATCHES,
  {
    IndicatorCode: 'WHOSIS_000099',
    IndicatorName: 'Adults aged &#8805; 20 years who are obese (%)',
  },
];

/** Total matches for "life expectancy" in CATALOG, so a default-limit page has more behind it. */
const TOTAL = 25;

const upstream = useGhoUpstream({
  match: (request) => request.url.startsWith(`${BASE}/Indicator?`),
  respond: () => odata(CATALOG, CATALOG.length),
});

/** Query params of the single full-catalog fetch the service emitted. */
const firstQuery = (): URLSearchParams => new URL(upstream.calls[0]!.request.url).searchParams;

toolContractSuite(whoSearchIndicators, {
  success: [
    {
      name: 'loads the full catalog once in stable order and pages decoded matches in memory',
      input: { query: 'life expectancy', limit: 2 },
      expected: {
        indicators: [
          { indicatorCode: 'WHOSIS_000001', indicatorName: 'Life expectancy at birth (years)' },
          {
            indicatorCode: 'WHOSIS_000002',
            indicatorName: 'Healthy life expectancy (HALE) at birth',
          },
        ],
      },
      assert: (result) => {
        expect(upstream.calls).toHaveLength(1);
        const query = firstQuery();
        expect(query.get('$orderby')).toBe('IndicatorCode');
        expect(query.get('$count')).toBe('true');
        expect(query.has('$filter')).toBe(false);
        expect(query.has('$top')).toBe(false);
        expect(query.has('$skip')).toBe(false);
        expect(result.structuredContent).toMatchObject({
          effectiveQuery: 'life expectancy',
          totalCount: TOTAL,
          hasMore: true,
          nextOffset: 2,
        });
        expect(JSON.stringify(result.content)).toContain('raise the limit');
      },
    },
    {
      name: 'accepts a full page from the warm cache without advising a larger limit',
      input: { query: 'life expectancy', limit: 1000, offset: 5 },
      assert: (result) => {
        expect(upstream.calls).toHaveLength(1);
        expect(result.structuredContent).toMatchObject({
          offset: 5,
          totalCount: TOTAL,
          hasMore: false,
        });
        expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
        expect(JSON.stringify(result.content)).not.toContain('raise the limit');
      },
    },
    {
      name: 'matches apostrophe and decoded Unicode queries from the warm cache',
      input: { query: "cote d'ivoire" },
      expected: {
        indicators: [
          { indicatorCode: 'COTE_HEALTH', indicatorName: "Cote d'Ivoire health metric" },
        ],
      },
      assert: () => {
        expect(upstream.calls).toHaveLength(1);
      },
    },
    {
      name: 'matches decoded superscript and inequality entities and queries over 20 words',
      input: { query: 'Mean BMI (kg/m²) (crude estimate)' },
      expected: {
        indicators: [
          { indicatorCode: 'NCD_BMI_MEANC', indicatorName: 'Mean BMI (kg/m²) (crude estimate)' },
        ],
      },
      assert: (result) => {
        expect(upstream.calls).toHaveLength(1);
        expect(JSON.stringify(result.content)).toContain('NCD_BMI_MEANC');
      },
    },
    {
      name: 'matches full 23-word indicator names without OData node limits',
      input: {
        query:
          'Probability (%) of dying between age 30 and exact age 70 from any of cardiovascular disease, cancer, diabetes, or chronic respiratory disease',
      },
      expected: {
        indicators: [
          {
            indicatorCode: 'NCDMORT3070',
            indicatorName:
              'Probability (%) of dying between age 30 and exact age 70 from any of cardiovascular disease, cancer, diabetes, or chronic respiratory disease',
          },
        ],
      },
      assert: () => {
        expect(upstream.calls).toHaveLength(1);
      },
    },
    {
      name: 'uses case-insensitive exact code fallback only after a name miss',
      input: { query: 'whs9_95' },
      expected: {
        indicators: [
          { indicatorCode: 'WHS9_95', indicatorName: 'Total fertility rate (per woman)' },
        ],
      },
      assert: (result) => {
        expect(upstream.calls).toHaveLength(1);
        expect(result.structuredContent).toMatchObject({ totalCount: 1, hasMore: false });
        expect(JSON.stringify(result.content)).toContain('Total fertility rate');
      },
    },
    {
      name: 'preserves the exact code result total beyond its last page',
      input: { query: 'WHS9_95', offset: 1 },
      expected: { indicators: [] },
      assert: (result) => {
        expect(upstream.calls).toHaveLength(1);
        expect(result.structuredContent).toMatchObject({ totalCount: 1, hasMore: false });
        expect(JSON.stringify(result.content)).toContain('last reachable offset is 0');
      },
    },
    {
      name: 'matches decoded ampersand entities on both surfaces',
      input: { query: 'R&D' },
      expected: {
        indicators: [
          {
            indicatorCode: 'GB_XPD_RSDV',
            indicatorName: 'Research and development (R&D) expenditure as a proportion of GDP',
          },
        ],
      },
      assert: (result) => {
        expect(upstream.calls).toHaveLength(1);
        expect(JSON.stringify(result.content)).toContain('R&D');
      },
    },
    {
      name: 'returns an empty page rather than an error when the offset runs past the end',
      input: { query: 'life expectancy', offset: 99 },
      expected: { indicators: [] },
      assert: (result) => {
        expect(upstream.calls).toHaveLength(1);
        expect((result.structuredContent as { notice?: string }).notice).toContain('99');
      },
    },
  ],
  errors: [
    {
      name: 'rejects a whitespace-only query',
      input: { query: ' \t ' },
      code: JsonRpcErrorCode.InvalidParams,
    },
    {
      name: 'rejects a post-decode whitespace-only query',
      input: { query: '&#32;' },
      code: JsonRpcErrorCode.ValidationError,
    },
    {
      name: 'does not match raw numeric character entity digits',
      input: { query: '8805' },
      code: JsonRpcErrorCode.NotFound,
      reason: 'no_results',
    },
    {
      name: 'does not treat partial indicator codes as prefixes',
      input: { query: 'MDG' },
      code: JsonRpcErrorCode.NotFound,
      reason: 'no_results',
    },
    {
      name: 'reports a keyword that matched no indicators',
      input: { query: 'nomatch' },
      code: JsonRpcErrorCode.NotFound,
      reason: 'no_results',
    },
  ],
});
