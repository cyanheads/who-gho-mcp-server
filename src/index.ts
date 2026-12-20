#!/usr/bin/env node
/**
 * @fileoverview who-gho-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import {
  whoDimensionValuesByParentResource,
  whoDimensionValuesPageResource,
  whoDimensionValuesResource,
} from './mcp-server/resources/definitions/who-dimension-values.resource.js';
import { whoIndicatorMetadataResource } from './mcp-server/resources/definitions/who-indicator-metadata.resource.js';
import { whoGetIndicatorMetadata } from './mcp-server/tools/definitions/who-get-indicator-metadata.tool.js';
import { whoListDimensionValues } from './mcp-server/tools/definitions/who-list-dimension-values.tool.js';
import { whoListDimensions } from './mcp-server/tools/definitions/who-list-dimensions.tool.js';
import { whoListIndicators } from './mcp-server/tools/definitions/who-list-indicators.tool.js';
import { whoQueryIndicatorData } from './mcp-server/tools/definitions/who-query-indicator-data.tool.js';
import { whoSearchIndicators } from './mcp-server/tools/definitions/who-search-indicators.tool.js';
import { initGhoService } from './services/gho/gho-service.js';

await createApp({
  name: 'who-gho-mcp-server',
  title: 'who-gho-mcp-server',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  // No handler calls ctx.requestInput, so no deployment needs a session. MCP_SESSION_MODE overrides.
  sessionMode: 'stateless',
  tools: [
    whoListDimensions,
    whoListDimensionValues,
    whoSearchIndicators,
    whoListIndicators,
    whoGetIndicatorMetadata,
    whoQueryIndicatorData,
  ],
  resources: [
    whoIndicatorMetadataResource,
    whoDimensionValuesResource,
    whoDimensionValuesPageResource,
    whoDimensionValuesByParentResource,
  ],
  prompts: [],
  skills: 'skills',
  instructions:
    'WHO Global Health Observatory MCP server. Use who_search_indicators or who_list_indicators to obtain indicator codes, then confirm observation availability and dimension types with who_get_indicator_metadata (up to 10 codes per call; listed catalog rows can hold no observations) before calling who_query_indicator_data. Resolve dimension value codes through who_list_dimensions → who_list_dimension_values. Metadata does not identify dimension positions; inspect returned type/value pairs before positional filtering. The public upstream API needs no key.',
  setup(core) {
    initGhoService(core.config, core.storage);
  },
});
