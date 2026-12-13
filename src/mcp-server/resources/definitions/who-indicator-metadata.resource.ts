/**
 * @fileoverview WHO GHO indicator metadata resource — fetch metadata by indicator code URI.
 * @module mcp-server/resources/definitions/who-indicator-metadata
 */

import { resource, z } from '@cyanheads/mcp-ts-core';
import { notFound } from '@cyanheads/mcp-ts-core/errors';
import { getGhoService } from '@/services/gho/gho-service.js';
import { availabilitySchema } from '@/services/gho/types.js';
import { wellFormed } from '@/utils/well-formed.js';

export const whoIndicatorMetadataResource = resource('who://indicator/{indicatorCode}/metadata', {
  name: 'who-indicator-metadata',
  description:
    'Get the canonical code, full name, observation availability and listed filter dimensions for one WHO GHO indicator before calling who_query_indicator_data. A missing dimension listing returns an empty dimensions array with dimensionsNote. Check availability separately and use who_search_indicators for an alternative when it is empty.',
  mimeType: 'application/json',
  params: z.object({
    indicatorCode: z.string().describe('Indicator code, e.g. "WHOSIS_000001".'),
  }),
  output: z.object({
    indicatorCode: z
      .string()
      .describe(
        'Canonical catalog code when resolved; otherwise the requested dimension-only code.',
      ),
    indicatorName: z
      .string()
      .describe('Decoded catalog name; the code itself when only dimension metadata resolves.'),
    availability: availabilitySchema,
    dimensions: z
      .array(
        z
          .object({
            dimension: z.string().describe('Dimension type code, e.g. "COUNTRY", "SEX".'),
            dimensionName: z.string().describe('Human-readable dimension name.'),
          })
          .describe('A dimension entry supported by this indicator.'),
      )
      .describe(
        'Dimensions this indicator supports. Empty when the GHO dimension table lists none — see dimensionsNote.',
      ),
    dimensionsNote: z
      .string()
      .optional()
      .describe(
        'When dimensions is empty, explains the missing listing and the next step given observation availability.',
      ),
  }),

  async handler(params, ctx) {
    const { indicators } = await getGhoService().getIndicatorMetadata([params.indicatorCode], ctx);
    const indicator = indicators[0];
    if (!indicator) {
      const echoedCode = wellFormed(params.indicatorCode);
      throw notFound(
        `Indicator "${echoedCode}" does not exist in the GHO catalog. Use who_search_indicators to find valid codes.`,
        { indicatorCode: echoedCode },
      );
    }
    return indicator;
  },
});
