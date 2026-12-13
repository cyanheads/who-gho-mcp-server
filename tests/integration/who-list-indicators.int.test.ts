/**
 * @fileoverview Tool-contract coverage for who_list_indicators — walking the catalog by
 * nextOffset through the real service's $top/$skip slice, clamped and unclamped, and the
 * past-the-end page, against a stubbed upstream.
 * @module tests/integration/who-list-indicators.int.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { whoListIndicators } from '@/mcp-server/tools/definitions/who-list-indicators.tool.js';
import { BASE, odata, useGhoUpstream } from './gho-upstream.js';

/** One entry past two full clamped pages, so a clamped walk reaches a third page. */
const CATALOG = Array.from({ length: 2001 }, (_, i) => ({
  IndicatorCode: `IND_${String(i).padStart(4, '0')}`,
  IndicatorName: `Indicator ${i}`,
}));

const upstream = useGhoUpstream({
  match: (request) => request.url.startsWith(`${BASE}/Indicator?`),
  respond: (request) => {
    const query = new URL(request.url).searchParams;
    const skip = Number(query.get('$skip'));
    return odata(CATALOG.slice(skip, skip + Number(query.get('$top'))), CATALOG.length);
  },
});

interface ListPage {
  hasMore: boolean;
  indicators: { indicatorCode: string }[];
  nextOffset?: number;
  notice?: string;
  offset: number;
}

/** Follows nextOffset from offset 0 until a page omits it; bounded so a loop fails fast. */
async function walk(limit: number) {
  const before = upstream.calls.length;
  const pages: { page: ListPage; text: string }[] = [];
  let offset: number | undefined = 0;
  for (let i = 0; i < 10 && offset !== undefined; i++) {
    const result = await runToolContract(whoListIndicators, { limit, offset });
    expect(result.isError).toBeFalsy();
    const page = result.structuredContent as unknown as ListPage;
    const text = result.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    pages.push({ page, text });
    offset = page.nextOffset;
  }
  expect(offset).toBeUndefined();
  const requests = upstream.calls.slice(before).map(({ request }) => {
    const query = new URL(request.url).searchParams;
    expect(query.get('$orderby')).toBe('IndicatorCode');
    return [query.get('$skip'), query.get('$top')];
  });
  return { pages, requests };
}

const more = (offset: number) =>
  `Showing 400 of 2001 indicators (offset ${offset}). Request offset ${offset + 400} for the next page, raise the limit (max 1000), or use who_search_indicators to narrow by keyword.`;
const CLAMP = 'Requested limit 1001; applied limit 1000.';

describe('who_list_indicators paging walk', () => {
  it('reaches every catalog entry exactly once by following nextOffset', async () => {
    const { pages, requests } = await walk(400);
    expect(requests).toEqual([
      ['0', '400'],
      ['400', '400'],
      ['800', '400'],
      ['1200', '400'],
      ['1600', '400'],
      ['2000', '400'],
    ]);
    expect(pages.map(({ page }) => [page.offset, page.nextOffset, page.hasMore])).toEqual([
      [0, 400, true],
      [400, 800, true],
      [800, 1200, true],
      [1200, 1600, true],
      [1600, 2000, true],
      [2000, undefined, false],
    ]);
    expect(pages.map(({ page }) => page.notice)).toEqual([
      more(0),
      more(400),
      more(800),
      more(1200),
      more(1600),
      undefined,
    ]);
    expect(pages.flatMap(({ page }) => page.indicators.map((i) => i.indicatorCode))).toEqual(
      CATALOG.map((i) => i.IndicatorCode),
    );
    for (const { page, text } of pages) {
      expect(text).toContain(`**offset:** ${page.offset}`);
      if (page.notice) expect(text).toContain(page.notice);
      else expect(text).not.toContain('nextOffset');
    }
  });

  it.each([1000, 1001])('walks at limit %i without advising a larger page', async (limit) => {
    const { pages, requests } = await walk(limit);
    expect(requests).toEqual([
      ['0', '1000'],
      ['1000', '1000'],
      ['2000', '1000'],
    ]);
    expect(pages.map(({ page }) => [page.offset, page.indicators.length, page.nextOffset])).toEqual(
      [
        [0, 1000, 1000],
        [1000, 1000, 2000],
        [2000, 1, undefined],
      ],
    );
    const prefix = limit === 1001 ? `${CLAMP} ` : '';
    expect(pages.map(({ page }) => page.notice)).toEqual([
      `${prefix}Showing 1000 of 2001 indicators (offset 0). Request offset 1000 for the next page or use who_search_indicators to narrow by keyword.`,
      `${prefix}Showing 1000 of 2001 indicators (offset 1000). Request offset 2000 for the next page or use who_search_indicators to narrow by keyword.`,
      limit === 1001 ? CLAMP : undefined,
    ]);
    for (const { page, text } of pages) {
      if (page.notice) expect(text).toContain(page.notice);
      expect(text).not.toContain('raise the limit');
      if (limit === 1000) expect(text).not.toContain('Requested limit');
    }
  });

  it.each([2001, 5000])(
    'returns an empty page with a past-the-end notice at offset %i',
    async (offset) => {
      const result = await runToolContract(whoListIndicators, { offset });
      expect(result.isError).toBeFalsy();
      const notice = `Offset ${offset} is at or beyond the 2001 indicators in the catalog; the last reachable offset is 2000.`;
      expect(result.structuredContent).toEqual({
        indicators: [],
        totalCount: 2001,
        offset,
        hasMore: false,
        pageInfo: `offset ${offset}, showing 0 of 2001`,
        notice,
      });
      expect(JSON.stringify(result.content)).toContain(notice);
      expect(
        new URL(upstream.calls[upstream.calls.length - 1]!.request.url).searchParams.get('$skip'),
      ).toBe(String(offset));
    },
  );
});
