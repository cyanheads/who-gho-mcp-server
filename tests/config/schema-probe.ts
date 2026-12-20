/** Subprocess probe: definitions must observe dotenv before constructing input schemas. */
import { z } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from '@/config/server-config.js';
import {
  whoDimensionValuesByParentResource,
  whoDimensionValuesPageResource,
} from '@/mcp-server/resources/definitions/who-dimension-values.resource.js';
import { whoGetIndicatorMetadata } from '@/mcp-server/tools/definitions/who-get-indicator-metadata.tool.js';
import { whoListDimensionValues } from '@/mcp-server/tools/definitions/who-list-dimension-values.tool.js';
import { whoListIndicators } from '@/mcp-server/tools/definitions/who-list-indicators.tool.js';
import { whoQueryIndicatorData } from '@/mcp-server/tools/definitions/who-query-indicator-data.tool.js';
import { whoSearchIndicators } from '@/mcp-server/tools/definitions/who-search-indicators.tool.js';

function acceptsPage(limit: number) {
  const page = { dimensionCode: 'COUNTRY', limit: String(limit), offset: '0' };
  return [
    whoSearchIndicators.input.safeParse({ query: 'x', limit }).success,
    whoListIndicators.input.safeParse({ limit }).success,
    whoListDimensionValues.input.safeParse({ dimension: 'SEX', limit }).success,
    whoQueryIndicatorData.input.safeParse({ indicator_code: 'X', limit }).success,
    whoDimensionValuesPageResource.params!.safeParse(page).success,
    whoDimensionValuesByParentResource.params!.safeParse({ ...page, parentCode: 'EUR' }).success,
  ];
}

process.stdout.write(
  JSON.stringify({
    clampLimits: getServerConfig().clampLimits,
    schemas: [
      whoSearchIndicators,
      whoListIndicators,
      whoListDimensionValues,
      whoQueryIndicatorData,
      whoGetIndicatorMetadata,
    ].map((definition) => z.toJSONSchema(definition.input)),
    resources: [
      z.toJSONSchema(whoDimensionValuesPageResource.params!),
      z.toJSONSchema(whoDimensionValuesByParentResource.params!),
    ],
    atCeiling: [
      ...acceptsPage(1000),
      whoListDimensionValues.input.safeParse({
        dimension: 'DATASOURCE',
        codes: Array(25).fill('X'),
      }).success,
    ],
    accepts: [
      ...acceptsPage(1001),
      whoGetIndicatorMetadata.input.safeParse({ indicator_codes: Array(11).fill('X') }).success,
      whoListDimensionValues.input.safeParse({
        dimension: 'DATASOURCE',
        codes: Array(26).fill('X'),
      }).success,
    ],
  }),
);
