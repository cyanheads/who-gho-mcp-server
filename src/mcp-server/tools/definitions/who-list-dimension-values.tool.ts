/**
 * @fileoverview List valid values for a WHO GHO dimension type.
 * @module mcp-server/tools/definitions/who-list-dimension-values
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import { getGhoService } from '@/services/gho/gho-service.js';
import {
  applyReadLimit,
  MAX_PAGE_SIZE,
  pageGuidance,
  readLimitSchema,
} from '@/utils/read-limit.js';
import { wellFormed } from '@/utils/well-formed.js';

/** Maximum codes resolved in one upstream request; remaining entries return in `unprocessedCodes`. */
const MAX_CODES_BATCH = 25;

export const whoListDimensionValues = tool('who_list_dimension_values', {
  title: 'List GHO Dimension Values',
  description:
    'List valid codes and labels for a WHO GHO dimension type such as COUNTRY, REGION, SEX, WORLDBANKINCOMEGROUP, or AGEGROUP. Use this to discover valid filter values before calling who_query_indicator_data, to confirm the WHO code for a country (including historical codes), or to resolve specific observation codes with codes without scanning a whole dimension. Use who_list_dimensions to discover all available dimension type codes. Results are paged in a deterministic order — resolve exact codes with codes (processes the first 25 entries and returns remaining entries in unprocessedCodes), narrow hierarchical dimensions with parent_code (e.g. the countries in one WHO region), and page the rest with offset.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({
    dimension: z
      .string()
      .min(1)
      .describe(
        'Dimension type code. Use who_list_dimensions to discover all available codes. Common values: COUNTRY, REGION, SEX, WORLDBANKINCOMEGROUP, AGEGROUP.',
      ),
    codes: z
      .array(z.string().trim().min(1))
      .min(1)
      .max(getServerConfig().clampLimits ? MAX_PAGE_SIZE : MAX_CODES_BATCH)
      .optional()
      .describe(
        'Exact dimension value codes to resolve, e.g. ["DATASOURCE_NLIS_312831", "DATASOURCE_NLIS_311568"]. Matches case-insensitively and returns canonical WHO spellings in Code order. Processes the first 25 entries and returns remaining entries in unprocessedCodes to submit next. Composes with parent_code.',
      ),
    parent_code: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Restrict results to values under one parent, e.g. dimension="COUNTRY" with parent_code="EUR" for the countries in the WHO European Region. Only hierarchical dimensions carry a parent; a filter that matches nothing returns an empty page for a valid dimension, not an error.',
      ),
    limit: readLimitSchema(MAX_PAGE_SIZE)
      .default(100)
      .describe(`Number of values to return per page. Default 100, max ${MAX_PAGE_SIZE}.`),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Zero-based offset into the values for this dimension and filter. Default 0. Read hasMore and nextOffset from the response to continue paging. An offset at or beyond totalCount returns an empty values array, not an error.',
      ),
  }),
  output: z.object({
    dimension: z.string().describe('The requested dimension type code.'),
    unprocessedCodes: z
      .array(z.string())
      .optional()
      .describe(
        'Remaining codes entries beyond the 25-entry batch cap, in their original order. Submit these codes next.',
      ),
    values: z
      .array(
        z
          .object({
            code: z
              .string()
              .describe('Dimension value code used as a filter in who_query_indicator_data.'),
            label: z.string().describe('Human-readable label for this value.'),
            parentCode: z
              .string()
              .optional()
              .describe('Parent value code, e.g. the WHO region code for a country entry.'),
            parentLabel: z
              .string()
              .optional()
              .describe('Human-readable label for the parent value.'),
            parentDimension: z
              .string()
              .optional()
              .describe('Parent dimension type, e.g. "REGION" for country entries.'),
          })
          .describe('A single valid value for this dimension type.'),
      )
      .describe('Valid values for this dimension type, for the requested page.'),
  }),

  // Agent-facing pagination context: the unpaged total, this page's position, and the
  // offset to request next. Lives in enrichment so it reaches structuredContent and
  // content[] alike without a format() entry.
  enrichment: {
    totalCount: z
      .number()
      .describe('Total values for this dimension and filter, before the limit is applied.'),
    offset: z.number().describe('Zero-based offset this page started at.'),
    hasMore: z
      .boolean()
      .describe('True when more values remain beyond this page. Pair with nextOffset to continue.'),
    pageInfo: z
      .string()
      .describe(
        'Human-readable page position, e.g. "offset 0, showing 100 of 234". Use to construct the next offset.',
      ),
    nextOffset: z
      .number()
      .optional()
      .describe(
        'Offset to request for the next page. Absent when this page reached the end of the values.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'Present when the requested limit or codes batch was bounded, values were withheld, an existing dimension has no published values, a parent_code or codes filter had unmatched entries, or the requested offset ran past the end. Explains what to do next.',
      ),
  },

  enrichmentTrailer: {
    notice: { render: (value: string) => escapeMarkdownInline(value) },
  },

  errors: [
    {
      reason: 'dimension_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The dimension returned no values and was confirmed absent by the dimension metadata endpoint.',
      recovery:
        'Use who_list_dimensions to discover valid dimension type codes and retry with a correct code.',
    },
    {
      reason: 'malformed_identifier',
      code: JsonRpcErrorCode.ValidationError,
      when: 'dimension carries an unpaired UTF-16 surrogate, so it cannot be encoded into the request URL.',
      recovery:
        'Re-send dimension as text with no unpaired UTF-16 surrogate — dimension type codes are ASCII letters and digits, and who_list_dimensions returns valid ones.',
    },
    {
      reason: 'query_too_long',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A query over the WHO query length limit returned HTTP 404.',
      recovery:
        'Retry with fewer or shorter codes in the codes array, or omit codes to page through the dimension.',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const { limit, notice: clampNotice } = applyReadLimit(
      input.limit,
      MAX_PAGE_SIZE,
      'who_list_dimension_values',
      ctx,
    );
    let processedCodes: string[] | undefined;
    let unprocessedCodes: string[] | undefined;
    let codesClampNotice: string | undefined;
    if (input.codes) {
      const { limit: codeLimit } = applyReadLimit(
        input.codes.length,
        MAX_CODES_BATCH,
        'who_list_dimension_values.codes',
        ctx,
      );
      processedCodes = input.codes.slice(0, codeLimit);
      if (input.codes.length > codeLimit) {
        unprocessedCodes = input.codes.slice(codeLimit).map(wellFormed);
        codesClampNotice = `Processed the first ${codeLimit} of ${input.codes.length} requested codes; submit unprocessedCodes in the next call.`;
      }
    }
    ctx.log.info('Fetching dimension values', {
      dimension: input.dimension,
      limit: input.limit,
      offset: input.offset,
      filtered: input.parent_code != null || processedCodes != null,
      ...(processedCodes && { codesCount: processedCodes.length }),
    });
    // Echo copies for the response. `dimension` reaches a URL path segment, where the
    // service refuses an unpaired surrogate outright, so only `parent_code` and `codes`
    // can carry one this far — all echoed inputs are repaired at the response boundary.
    const echoedDimension = wellFormed(input.dimension);
    const echoedParentCode = input.parent_code ? wellFormed(input.parent_code) : undefined;
    const { values, total } = await getGhoService()
      .listDimensionValues(
        {
          dimensionCode: input.dimension,
          limit,
          offset: input.offset,
          ...(input.parent_code && { parentCode: input.parent_code }),
          ...(processedCodes && { codes: processedCodes }),
        },
        ctx,
      )
      .catch((err: unknown) => {
        // Re-fail with the typed contract reason so the recovery hint names the input
        // field. The rejected code is left out of the failure data on purpose: it is
        // the caller's own unpaired surrogate, and echoing it puts it back on the wire.
        const reason = (err as { data?: { reason?: string } } | null)?.data?.reason;
        if (reason === 'dimension_not_found') {
          throw ctx.fail(
            'dimension_not_found',
            `Dimension "${echoedDimension}" does not exist in the GHO catalog.`,
          );
        }
        if (reason === 'malformed_identifier') {
          throw ctx.fail(
            'malformed_identifier',
            'The dimension value cannot be encoded into a request URL — it contains an unpaired UTF-16 surrogate.',
          );
        }
        throw err;
      });

    const nextOffset = input.offset + values.length;
    const hasMore = nextOffset < total;
    const pastEnd = total > 0 && input.offset >= total;

    ctx.enrich.total(total);
    ctx.enrich({
      offset: input.offset,
      hasMore,
      pageInfo: `offset ${input.offset}, showing ${values.length} of ${total}`,
      ...(hasMore && { nextOffset }),
    });

    const unmatchedCodes: string[] = [];
    if (processedCodes && input.offset === 0 && !hasMore) {
      const returnedCodes = new Set(values.map((v) => v.code.toLowerCase()));
      const seenUnmatched = new Set<string>();
      for (const code of processedCodes) {
        const key = code.toLowerCase();
        if (!returnedCodes.has(key) && !seenUnmatched.has(key)) {
          seenUnmatched.add(key);
          unmatchedCodes.push(wellFormed(code));
        }
      }
    }

    // `notice` is last-wins — compose the applicable segments and write once.
    const parentSuffix = echoedParentCode ? ` with parent_code "${echoedParentCode}"` : '';
    const notices: string[] = [];
    if (clampNotice) notices.push(clampNotice);
    if (codesClampNotice) notices.push(codesClampNotice);
    if (pastEnd) {
      notices.push(
        `Offset ${input.offset} is at or beyond the ${total} values matching this request; the last reachable offset is ${total - 1}.`,
      );
    } else if (total === 0) {
      if (processedCodes) {
        const unmatchedSuffix = unmatchedCodes.length
          ? ` Unmatched codes: ${unmatchedCodes.join(', ')}.`
          : '';
        notices.push(
          `No values in dimension "${echoedDimension}" matched the requested codes${parentSuffix}. The dimension exists; the filter matched nothing.${unmatchedSuffix}`,
        );
      } else if (echoedParentCode) {
        notices.push(
          `No values in dimension "${echoedDimension}" have parent_code "${echoedParentCode}". The dimension exists; the filter matched nothing. Drop parent_code to list every value, or use who_list_dimension_values on the parent dimension to find a valid code.`,
        );
      } else {
        notices.push(
          `Dimension "${echoedDimension}" exists in the GHO catalog but has no published values.`,
        );
      }
    } else {
      if (unmatchedCodes.length > 0) {
        notices.push(
          `Unmatched codes in dimension "${echoedDimension}"${parentSuffix}: ${unmatchedCodes.join(', ')}.`,
        );
      }
      if (hasMore) {
        notices.push(
          `Showing ${values.length} of ${total} values (offset ${input.offset}). ${pageGuidance(nextOffset, limit, 'narrow the results with parent_code')}`,
        );
      }
    }

    if (notices.length) ctx.enrich.notice(notices.join(' '));
    return {
      dimension: echoedDimension,
      ...(unprocessedCodes && { unprocessedCodes }),
      values,
    };
  },

  format: (result) => {
    const lines = [
      `**Dimension: ${escapeMarkdownInline(result.dimension)}** (${result.values.length} values)`,
      '',
    ];
    for (const v of result.values) {
      const parentCode =
        v.parentCode !== undefined ? ` parentCode=${escapeMarkdownInline(v.parentCode)}` : '';
      const parentLabel =
        v.parentLabel !== undefined ? ` parentLabel=${escapeMarkdownInline(v.parentLabel)}` : '';
      const parentDimension =
        v.parentDimension !== undefined
          ? ` parentDimension=${escapeMarkdownInline(v.parentDimension)}`
          : '';
      lines.push(
        `- **${escapeMarkdownInline(v.code)}**: ${escapeMarkdownInline(v.label)}${parentCode}${parentLabel}${parentDimension}`,
      );
    }
    if (result.unprocessedCodes !== undefined) {
      if (result.values.length > 0) lines.push('');
      lines.push(
        `**Unprocessed codes:** ${result.unprocessedCodes.map(escapeMarkdownInline).join(', ')}. Submit these codes next; only the first ${MAX_CODES_BATCH} entries were processed.`,
      );
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
