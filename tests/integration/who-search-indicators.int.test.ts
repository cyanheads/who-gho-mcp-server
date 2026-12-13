/**
 * @fileoverview Tool-contract coverage for who_search_indicators — keyword search,
 * paging, and the empty-page-versus-no-results split against a stubbed upstream.
 * @module tests/integration/who-search-indicators.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { toolContractSuite } from '@cyanheads/mcp-ts-core/testing/vitest';
import { expect } from 'vitest';
import { whoSearchIndicators } from '@/mcp-server/tools/definitions/who-search-indicators.tool.js';
import { BASE, odata, useGhoUpstream } from './gho-upstream.js';

const MATCHES = [
  { IndicatorCode: 'WHOSIS_000001', IndicatorName: 'Life expectancy at birth (years)' },
  { IndicatorCode: 'WHOSIS_000002', IndicatorName: 'Healthy life expectancy (HALE) at birth' },
];

/** Total matches upstream reports, so a default-limit page still has more behind it. */
const TOTAL = 25;

const upstream = useGhoUpstream({
  match: (request) => request.url.startsWith(`${BASE}/Indicator?`),
  respond: (request) => {
    const url = new URL(request.url);
    const filter = url.searchParams.get('$filter') ?? '';
    if (filter.includes('nomatch')) return odata([], 0);
    const skip = Number(url.searchParams.get('$skip'));
    if (filter === "IndicatorCode eq 'WHS9_95'")
      return odata(
        skip > 0
          ? []
          : [{ IndicatorCode: 'WHS9_95', IndicatorName: 'Total fertility rate (per woman)' }],
        1,
      );
    if (filter === "IndicatorCode eq 'MDG'") return odata([], 0);
    if (
      filter.includes("contains(IndicatorName,'WHS9_95')") ||
      filter.includes("contains(IndicatorName,'MDG')")
    )
      return odata([], 0);
    if (filter.includes('R&D'))
      return odata([{ IndicatorCode: 'GB_XPD_RSDV', IndicatorName: 'R&amp;D expenditure' }], 1);
    return odata(skip >= TOTAL ? [] : MATCHES, TOTAL);
  },
});

/** Query params of the request the service just emitted. */
const lastQuery = (): URLSearchParams =>
  new URL(upstream.calls[upstream.calls.length - 1]!.request.url).searchParams;

toolContractSuite(whoSearchIndicators, {
  success: [
    {
      name: 'returns matches and emits a contains() filter over a stable catalog order',
      input: { query: 'life expectancy' },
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
        const query = lastQuery();
        expect(query.get('$filter')).toBe(
          "contains(IndicatorName,'life') and contains(IndicatorName,'expectancy')",
        );
        expect(query.get('$orderby')).toBe('IndicatorCode');
        expect(query.get('$top')).toBe('20');
        expect(query.get('$skip')).toBe('0');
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
      name: 'accepts a full page and advances by actual matches without suggesting a larger limit',
      input: { query: 'life', limit: 1000, offset: 5 },
      assert: (result) => {
        expect(lastQuery().get('$top')).toBe('1000');
        const notice =
          'Showing 2 of 25 matches (offset 5). Request offset 7 for the next page or refine the query for more targeted results.';
        expect(result.structuredContent).toMatchObject({ nextOffset: 7, notice });
        expect(JSON.stringify(result.content)).toContain(notice);
      },
    },
    {
      name: 'doubles apostrophes in the search literal',
      input: { query: "cote d'ivoire" },
      assert: () => {
        expect(lastQuery().get('$filter')).toBe(
          "contains(IndicatorName,'cote') and contains(IndicatorName,'d''ivoire')",
        );
      },
    },
    {
      name: 'uses exact code fallback only after a name miss',
      input: { query: 'WHS9_95' },
      expected: {
        indicators: [
          { indicatorCode: 'WHS9_95', indicatorName: 'Total fertility rate (per woman)' },
        ],
      },
      assert: (result) => {
        expect(lastQuery().get('$filter')).toBe("IndicatorCode eq 'WHS9_95'");
        expect(result.structuredContent).toMatchObject({ totalCount: 1, hasMore: false });
        expect(JSON.stringify(result.content)).toContain('Total fertility rate');
      },
    },
    {
      name: 'preserves the exact code result total beyond its last page',
      input: { query: 'WHS9_95', offset: 1 },
      expected: { indicators: [] },
      assert: (result) => {
        expect(result.structuredContent).toMatchObject({ totalCount: 1, hasMore: false });
        expect(JSON.stringify(result.content)).toContain('last reachable offset is 0');
      },
    },
    {
      name: 'searches both ampersand forms and returns decoded names on both surfaces',
      input: { query: 'R&D' },
      expected: {
        indicators: [{ indicatorCode: 'GB_XPD_RSDV', indicatorName: 'R&D expenditure' }],
      },
      assert: (result) => {
        expect(lastQuery().get('$filter')).toBe(
          "(contains(IndicatorName,'R&D') or contains(IndicatorName,'R&amp;D'))",
        );
        expect(JSON.stringify(result.content)).toContain('R&D expenditure');
      },
    },
    {
      name: 'returns an empty page rather than an error when the offset runs past the end',
      input: { query: 'life expectancy', offset: 99 },
      expected: { indicators: [] },
      assert: (result) => {
        expect(lastQuery().get('$skip')).toBe('99');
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
