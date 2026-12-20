/**
 * @fileoverview Query data rows for a WHO GHO indicator with spatial, temporal, and dimension filters.
 * @module mcp-server/tools/definitions/who-query-indicator-data
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getGhoService } from '@/services/gho/gho-service.js';
import {
  applyReadLimit,
  MAX_PAGE_SIZE,
  pageGuidance,
  readLimitSchema,
} from '@/utils/read-limit.js';
import { wellFormed } from '@/utils/well-formed.js';

const SEX_VALUES = ['SEX_BTSX', 'SEX_FMLE', 'SEX_MLE'] as const;
const COUNTRY_GUIDANCE =
  'Use WHO country codes such as JPN instead of JP. Find codes with who_list_dimension_values (dimension="COUNTRY").';

/**
 * Per sort mode: the OData `$orderby` clause sent upstream, the `label` echoed back in
 * the applied-filters enrichment, and how the returned `slice` is named in the truncation
 * notice. Every clause terminates in `Id` — a unique row key — so the ordering is total:
 * without it, rows sharing (TimeDim, SpatialDim, Dim1) but differing in Dim2/Dim3 form a
 * tie group the upstream may order freely, which would let offset paging repeat rows on
 * one page and omit them from another.
 */
const SORT_MODES = {
  year_desc: {
    numericOnly: false,
    orderBy: 'TimeDim desc,SpatialDim,Dim1,Id',
    label: 'most recent first (year_desc)',
    slice: 'most recent',
  },
  year_asc: {
    numericOnly: false,
    orderBy: 'TimeDim asc,SpatialDim,Dim1,Id',
    label: 'earliest first (year_asc)',
    slice: 'earliest',
  },
  value_desc: {
    numericOnly: true,
    orderBy: 'NumericValue desc,SpatialDim,Id',
    label: 'highest value first (value_desc)',
  },
  value_asc: {
    numericOnly: true,
    orderBy: 'NumericValue asc,SpatialDim,Id',
    label: 'lowest value first (value_asc)',
  },
} as const;

export const whoQueryIndicatorData = tool('who_query_indicator_data', {
  title: 'Query WHO GHO Indicator Data',
  description:
    'Query data rows for a single WHO GHO indicator with optional spatial, temporal, and dimension filters. Returns rows with numeric values, uncertainty intervals (Low/High), and spatial/time metadata. This is the primary data-fetching tool in the find-then-query workflow: use who_search_indicators to find the indicator code, optionally call who_get_indicator_metadata to confirm which filter dimensions are valid, then call this tool. Discover positional filters from returned dim1Type/dim1, dim2Type/dim2 and dim3Type/dim3 pairs; metadata alone does not identify a slot. Spatial filters are mutually exclusive per call: provide only one of country_codes, region_codes, income_group_codes, or spatial_type — mixing them triggers an error. spatial_type selects any geography type rows carry in spatialDimType, including aggregates such as GLOBAL and WORLDBANKREGION; narrow it with spatial_codes. Omitting all spatial filters returns all geographies (may be large; use limit to cap). The sex filter only applies when the indicator uses SEX as its first cross-cutting dimension — otherwise the call fails with no_data on a populated indicator. Check who_get_indicator_metadata for listed dimensions and availability. A confirmed zero across all observations returns indicator_empty even when filters or numeric ranking are applied. Rows are returned in a deterministic order (most recent first by default), so a capped result is the top of a defined slice rather than an arbitrary sample; page through the rest with offset.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({
    indicator_code: z
      .string()
      .min(1)
      .describe(
        'Indicator code to query, e.g. "WHOSIS_000001". Use who_search_indicators to find codes.',
      ),
    country_codes: z
      // Exclude precisely two ASCII letters after trimming. Express the complement
      // without lookahead so schema-driven generators can also read the pattern.
      .array(
        z
          .string()
          .min(1)
          .regex(/^\s*(?:$|[^A-Za-z\s]|[A-Za-z](?:$|[^A-Za-z]|[A-Za-z]\s*\S))/, COUNTRY_GUIDANCE),
      )
      .optional()
      .describe(
        `WHO country codes, including historical ME1 and SDN736, or unique WHO labels such as Kenya. Labels ignore case and surrounding whitespace but require exact punctuation and accents. Mixed lists retain usable entries and report skipped labels. ${COUNTRY_GUIDANCE} Mutually exclusive with region_codes, income_group_codes, and spatial_type.`,
      ),
    region_codes: z
      .array(z.string().min(1))
      .optional()
      .describe(
        'WHO region codes to filter on, e.g. ["AFR","EUR","AMR","EMR","SEAR","WPR"]. Returns the aggregate row for each named WHO region. For the world aggregate or another aggregate geography type, use spatial_type instead (e.g. spatial_type "GLOBAL"). To get country-level data for a region, use who_list_dimension_values with dimension="COUNTRY" and parent_code set to the region code to retrieve WHO country codes, then pass those to country_codes. Use who_list_dimension_values with dimension="REGION" to see all valid region codes. Mutually exclusive with country_codes, income_group_codes, and spatial_type.',
      ),
    income_group_codes: z
      .array(z.string().min(1))
      .optional()
      .describe(
        'World Bank income group codes, e.g. ["WB_HI","WB_LMI","WB_LI","WB_UMI"]. Use who_list_dimension_values with dimension="WORLDBANKINCOMEGROUP" to see all valid codes. Mutually exclusive with country_codes, region_codes, and spatial_type.',
      ),
    spatial_type: z
      .string()
      .optional()
      .describe(
        'Geography type to return, matched against the spatialDimType rows carry, e.g. "GLOBAL" for the world aggregate, "WORLDBANKREGION", "UNSDGREGION", or "GBDREGION". Alone it returns every row of that type; narrow it with spatial_codes. Passed through as given — a type the indicator does not carry returns no_data on a populated indicator. Mutually exclusive with country_codes, region_codes, and income_group_codes. Empty strings are ignored with a notice.',
      ),
    spatial_codes: z
      .array(z.string().min(1))
      .optional()
      .describe(
        'Codes narrowing spatial_type to specific geographies, e.g. ["WB_SSA"] with spatial_type "WORLDBANKREGION". Requires spatial_type. Discover codes with who_list_dimension_values, passing the spatial type as the dimension. Empty arrays are ignored with a notice.',
      ),
    year_from: z
      .number()
      .int()
      .optional()
      .describe(
        'Include periods ending in or after this year, e.g. 2015. Uses year if the end date is missing.',
      ),
    year_to: z
      .number()
      .int()
      .optional()
      .describe(
        'Include periods beginning in or before this year, e.g. 2023. Uses year if the start date is missing.',
      ),
    sex: z
      .enum(SEX_VALUES)
      .optional()
      .describe(
        'Filter on sex dimension: SEX_BTSX (both sexes), SEX_FMLE (female), SEX_MLE (male). Only applies when the indicator uses SEX as its first cross-cutting dimension.',
      ),
    dim1_value: z
      .string()
      .optional()
      .describe(
        'Value filter for indicators whose first cross-cutting dimension is not SEX: the full prefixed code as returned in dim1, e.g. an AGEGROUP code like "AGEGROUP_YEARS05-14". Ignored when sex is also provided.',
      ),
    dim2_value: z
      .string()
      .optional()
      .describe(
        'Value filter for the second cross-cutting dimension: the full prefixed code as returned in dim2, e.g. AGEGROUP_DAYS0-27. Discover the position from returned dim2Type/dim2 pairs; metadata does not identify the slot. Empty strings are ignored with a notice.',
      ),
    dim3_value: z
      .string()
      .optional()
      .describe(
        'Value filter for the third cross-cutting dimension: the full prefixed code as returned in dim3, e.g. CHILDCAUSE_CH9. Discover the position from returned dim3Type/dim3 pairs; metadata does not identify the slot. Empty strings are ignored with a notice.',
      ),
    data_source: z
      .string()
      .optional()
      .describe(
        'Data-source filter for indicators that publish estimates from several surveys or sources for the same country, year, and sex: the full code, DATASOURCE_ prefix included, as returned in dataSourceDim or by who_list_dimension_values with dimension="DATASOURCE", e.g. "DATASOURCE_NLIS_312831". Passed through as given — a code that matches no row returns no_data on a populated indicator. Composes with any spatial filter. Empty strings are ignored with a notice.',
      ),
    include_uncertainty: z
      .boolean()
      .default(true)
      .describe('Include Low and High uncertainty interval bounds in output. Default true.'),
    limit: readLimitSchema(MAX_PAGE_SIZE)
      .default(25)
      .describe(`Maximum number of data rows to return. Default 25, max ${MAX_PAGE_SIZE}.`),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Zero-based row offset for pagination. Default 0. Pages are stable because rows are returned in a deterministic order — read hasMore and nextOffset from the response to continue. An offset at or beyond a positive totalRows returns an empty rows array, not an error.',
      ),
    sort: z
      .enum(['year_desc', 'year_asc', 'value_desc', 'value_asc'])
      .default('year_desc')
      .describe(
        'year_desc (default) sorts by reporting year, newest first. year_asc starts with the earliest. Both include rows without numbers and break ties by spatial code, Dim1 and row ID. value_desc (highest first) and value_asc (lowest first) rank every matching numeric observation, breaking ties by spatial code and row ID. For country comparisons, match the period, geography type, sex, age group and data source where applicable.',
      ),
  }),
  output: z.object({
    rows: z
      .array(
        z
          .object({
            indicatorCode: z.string().describe('Indicator code for this row.'),
            spatialDimType: z
              .string()
              .optional()
              .describe(
                'Spatial dimension type: COUNTRY, REGION, WORLDBANKINCOMEGROUP, GLOBAL, etc. Pass to spatial_type to query every row of that type.',
              ),
            spatialDim: z
              .string()
              .optional()
              .describe(
                'Spatial dimension value, e.g. "JPN", "AFR", "WB_HI". Resolve codes to labels with who_list_dimension_values using dimension=spatialDimType and codes.',
              ),
            parentLocation: z
              .string()
              .optional()
              .describe(
                'Name of the WHO region this row sits under, e.g. "Western Pacific" for a JPN row. Not a label for spatialDim itself — the upstream row carries no name for its own spatial entity. Absent when spatialDim is already a region or income group.',
              ),
            parentLocationCode: z
              .string()
              .optional()
              .describe(
                'Code of the WHO region this row sits under, e.g. "WPR". Pass to region_codes to query that region\'s own aggregate rows. Absent alongside parentLocation.',
              ),
            year: z
              .number()
              .optional()
              .describe(
                'WHO reporting year (TimeDim), which can be the end of a multi-year period. Absent when WHO omits TimeDim.',
              ),
            period: z
              .string()
              .optional()
              .describe(
                'Published time label (TimeDimensionValue), e.g. "2010-2017". Omitted when absent or identical to year. A period alone does not identify a survey date.',
              ),
            dim1Type: z
              .string()
              .optional()
              .describe('First cross-cutting dimension type, e.g. "SEX".'),
            dim1: z
              .string()
              .optional()
              .describe(
                'First cross-cutting dimension value, e.g. "SEX_BTSX". Resolve codes to labels with who_list_dimension_values using dimension=dim1Type and codes.',
              ),
            dim2Type: z
              .string()
              .optional()
              .describe('Second cross-cutting dimension type, e.g. "AGEGROUP".'),
            dim2: z
              .string()
              .optional()
              .describe(
                'Second cross-cutting dimension value. Resolve codes to labels with who_list_dimension_values using dimension=dim2Type and codes.',
              ),
            dim3Type: z
              .string()
              .optional()
              .describe('Third cross-cutting dimension type, e.g. CHILDCAUSE.'),
            dim3: z
              .string()
              .optional()
              .describe(
                'Third cross-cutting dimension value. Resolve codes to labels with who_list_dimension_values using dimension=dim3Type and codes.',
              ),
            dataSourceDimType: z
              .string()
              .optional()
              .describe(
                'Data-source dimension type, "DATASOURCE" when the indicator records the source survey or estimate.',
              ),
            dataSourceDim: z
              .string()
              .optional()
              .describe(
                'Data-source code, e.g. "DATASOURCE_NLIS_312831". Rows that share country, year, and dimensions but differ here are estimates from different sources — compare within one source, pass the code to data_source to select it, or resolve codes to labels with who_list_dimension_values using dimension="DATASOURCE" and codes.',
              ),
            numericValue: z.number().optional().describe('Machine-readable numeric value.'),
            low: z
              .number()
              .optional()
              .describe(
                'Lower bound of the uncertainty interval. Present when include_uncertainty is true and the upstream provides it.',
              ),
            high: z
              .number()
              .optional()
              .describe(
                'Upper bound of the uncertainty interval. Present when include_uncertainty is true and the upstream provides it.',
              ),
            displayValue: z
              .string()
              .optional()
              .describe('Formatted display string as provided by WHO, e.g. "84.5 [84.5-84.5]".'),
            comments: z
              .string()
              .optional()
              .describe('Data source notes or comments attached to this row.'),
          })
          .describe('A single data row from the GHO indicator dataset.'),
      )
      .describe('Data rows matching the query.'),
  }),

  // Agent-facing result context: effective filter echo, total row count, and truncation
  // notice when the limit was reached. Lives in enrichment so it reaches structuredContent
  // + content[] alike without a format() entry.
  enrichment: {
    appliedFilters: z
      .object({
        indicatorCode: z.string().describe('Indicator code that was queried.'),
        spatialFilter: z
          .string()
          .optional()
          .describe(
            'Active spatial filter summary, e.g. "country_codes: JPN,USA", "region_codes: EUR", or "spatial_type: WORLDBANKREGION; spatial_codes: WB_SSA".',
          ),
        yearRange: z
          .string()
          .optional()
          .describe('Applied year range, e.g. "2015–2023". Absent when no year filter was set.'),
        sex: z.string().optional().describe('Sex filter value applied, if any.'),
        dim1Value: z.string().optional().describe('dim1_value filter applied, if any.'),
        dim2Value: z.string().optional().describe('dim2_value filter applied, if any.'),
        dim3Value: z.string().optional().describe('dim3_value filter applied, if any.'),
        dataSource: z.string().optional().describe('data_source filter applied, if any.'),
        ordering: z
          .string()
          .describe('Row ordering applied to the query, e.g. "most recent first (year_desc)".'),
      })
      .describe('Filters that were applied to the query.'),
    totalRows: z
      .number()
      .optional()
      .describe(
        'Total row count matching the query before the limit, when WHO provides a consistent count.',
      ),
    totalCount: z
      .number()
      .optional()
      .describe('Alias of totalRows for cross-tool consistency — total rows before the limit.'),
    truncated: z
      .boolean()
      .optional()
      .describe('True when the result was capped at the requested limit.'),
    offset: z.number().describe('Zero-based row offset this page started at.'),
    hasMore: z
      .boolean()
      .optional()
      .describe(
        'True when rows remain beyond this page. Pair with nextOffset to continue. Absent when the total is unknown.',
      ),
    pageInfo: z
      .string()
      .describe(
        'Human-readable page position, e.g. "offset 0, showing 25 of 12936". Use to construct the next offset.',
      ),
    nextOffset: z
      .number()
      .optional()
      .describe(
        'Offset to request for the next page. Absent when the end is reached or the total is unknown.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'Explains numeric-only ranking, ignored filters, unmatched codes, limit adjustments or paging, including how to reach remaining rows.',
      ),
  },

  enrichmentTrailer: {
    appliedFilters: {
      render: (filters) => {
        const parts: string[] = [`- **Indicator:** ${escapeMarkdownInline(filters.indicatorCode)}`];
        if (filters.spatialFilter)
          parts.push(`- **Spatial:** ${escapeMarkdownInline(filters.spatialFilter)}`);
        if (filters.yearRange)
          parts.push(`- **Years:** ${escapeMarkdownInline(filters.yearRange)}`);
        if (filters.sex) parts.push(`- **Sex:** ${escapeMarkdownInline(filters.sex)}`);
        if (filters.dim1Value) parts.push(`- **Dim1:** ${escapeMarkdownInline(filters.dim1Value)}`);
        if (filters.dim2Value) parts.push(`- **Dim2:** ${escapeMarkdownInline(filters.dim2Value)}`);
        if (filters.dim3Value) parts.push(`- **Dim3:** ${escapeMarkdownInline(filters.dim3Value)}`);
        if (filters.dataSource)
          parts.push(`- **Data source:** ${escapeMarkdownInline(filters.dataSource)}`);
        parts.push(`- **Ordering:** ${escapeMarkdownInline(filters.ordering)}`);
        return `**Applied Filters:**\n${parts.join('\n')}`;
      },
    },
    notice: { render: (notice: string) => `**Notice:** ${escapeMarkdownInline(notice)}` },
  },

  errors: [
    {
      reason: 'unresolved_country',
      code: JsonRpcErrorCode.ValidationError,
      when: 'No country label matched a unique WHO COUNTRY entry.',
      recovery: COUNTRY_GUIDANCE,
      thrownBy: 'service',
    },
    {
      reason: 'country_lookup_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'WHO did not return a complete COUNTRY vocabulary and no country codes were supplied.',
      recovery: COUNTRY_GUIDANCE,
      thrownBy: 'service',
    },
    {
      reason: 'indicator_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The indicator code returned HTTP 404 within the WHO query length limit.',
      recovery: 'Use who_search_indicators to find the correct indicator code and retry.',
    },
    {
      reason: 'query_too_long',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A query over the WHO query length limit returned HTTP 404.',
      recovery:
        'Retry with fewer codes or shorter filters. For all countries, use spatial_type="COUNTRY" without country_codes.',
      thrownBy: 'service',
    },
    {
      reason: 'indicator_empty',
      code: JsonRpcErrorCode.NotFound,
      when: 'WHO reports zero observations for this indicator without any filters.',
      recovery:
        'Use who_search_indicators to find candidate indicators for this topic, then check their availability with who_get_indicator_metadata (one call checks up to 10 candidate codes) before querying.',
    },
    {
      reason: 'no_data',
      code: JsonRpcErrorCode.NotFound,
      when: 'The query returned no rows and the indicator has observations or its availability is unknown.',
      recovery:
        'If sorting by value, use year_desc or year_asc to include rows without numeric values. Broaden the filters: remove the year range, try different spatial codes or another spatial_type, or remove the sex, dim1_value, dim2_value, dim3_value, or data_source filter. dim1_value, dim2_value, and dim3_value take the full prefixed codes as returned in dim1, dim2, and dim3 (e.g. CHILDCAUSE_CH9), and data_source the full code as returned in dataSourceDim. Use who_get_indicator_metadata to confirm which dimensions this indicator supports.',
    },
    {
      reason: 'ambiguous_spatial_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'More than one of country_codes, region_codes, income_group_codes, or spatial_type were provided.',
      recovery:
        'Provide only one of country_codes, region_codes, income_group_codes, or spatial_type per call. To compare countries and regions, make separate calls.',
    },
    {
      reason: 'spatial_codes_without_type',
      code: JsonRpcErrorCode.ValidationError,
      when: 'spatial_codes was provided without spatial_type, so the codes name no geography type.',
      recovery:
        'Add spatial_type naming the geography type the codes belong to (e.g. WORLDBANKREGION), or pass country, WHO region, or income group codes through country_codes, region_codes, or income_group_codes instead.',
    },
    {
      reason: 'invalid_year_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'year_from is greater than year_to, so the time filter can match no rows.',
      recovery:
        'Set year_from less than or equal to year_to, or drop one bound to leave the range open.',
    },
    {
      reason: 'invalid_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The GHO API rejected the generated OData query because a supplied filter value is not a valid literal.',
      recovery:
        'Check the spatial codes, spatial_type, data_source, and dim1_value, dim2_value, or dim3_value for stray quotes or punctuation, then confirm valid codes with who_list_dimension_values and retry.',
    },
    {
      reason: 'malformed_identifier',
      code: JsonRpcErrorCode.ValidationError,
      when: 'indicator_code carries an unpaired UTF-16 surrogate, so it cannot be encoded into the request URL.',
      recovery:
        'Re-send indicator_code as text with no unpaired UTF-16 surrogate — codes are ASCII letters, digits, and underscores, and who_search_indicators returns valid ones.',
    },
  ],

  async handler(input, ctx) {
    const { limit, notice: clampNotice } = applyReadLimit(
      input.limit,
      MAX_PAGE_SIZE,
      'who_query_indicator_data',
      ctx,
    );
    // Validate mutual exclusion of spatial filters. Empty arrays and an empty spatial_type
    // are ignored (with a notice below), so they count as absent here too.
    const spatialCount =
      [input.country_codes, input.region_codes, input.income_group_codes].filter(
        (arr) => arr?.length,
      ).length + (input.spatial_type ? 1 : 0);
    if (spatialCount > 1) {
      throw ctx.fail(
        'ambiguous_spatial_filter',
        'Provide only one of country_codes, region_codes, income_group_codes, or spatial_type per call.',
      );
    }
    if (input.spatial_codes?.length && !input.spatial_type) {
      throw ctx.fail(
        'spatial_codes_without_type',
        'spatial_codes requires spatial_type, the geography type the codes belong to.',
      );
    }

    if (input.year_from != null && input.year_to != null && input.year_from > input.year_to) {
      throw ctx.fail(
        'invalid_year_range',
        `year_from (${input.year_from}) is after year_to (${input.year_to}), so the time filter matches no rows.`,
      );
    }

    // Echo copies for the response. `indicator_code` reaches a URL path segment, where
    // the service refuses an unpaired surrogate outright, so in practice only the filter
    // values can carry one this far — all are repaired so the echo boundary holds without
    // depending on which upstream route a value happens to take. The raw values still go
    // to the service, leaving the request and its fast-fail on the code unchanged.
    const echoedCode = wellFormed(input.indicator_code);

    ctx.log.info('Querying indicator data', {
      indicatorCode: input.indicator_code,
      spatialCount,
      yearFrom: input.year_from,
      yearTo: input.year_to,
    });

    const sortMode = SORT_MODES[input.sort];
    const queryParams = {
      indicatorCode: input.indicator_code,
      includeUncertainty: input.include_uncertainty,
      limit,
      offset: input.offset,
      orderBy: sortMode.orderBy,
      numericOnly: sortMode.numericOnly,
      ...(input.country_codes?.length && { countryCodes: input.country_codes }),
      ...(input.region_codes?.length && { regionCodes: input.region_codes }),
      ...(input.income_group_codes?.length && { incomeGroupCodes: input.income_group_codes }),
      ...(input.spatial_type && { spatialType: input.spatial_type }),
      // Non-empty spatial_codes implies spatial_type — the guard above rejects the rest.
      ...(input.spatial_codes?.length && { spatialCodes: input.spatial_codes }),
      ...(input.year_from != null && { yearFrom: input.year_from }),
      ...(input.year_to != null && { yearTo: input.year_to }),
      ...(input.sex && { sex: input.sex }),
      ...(!input.sex && input.dim1_value && { dim1Value: input.dim1_value }),
      ...(input.dim2_value && { dim2Value: input.dim2_value }),
      ...(input.dim3_value && { dim3Value: input.dim3_value }),
      ...(input.data_source && { dataSource: input.data_source }),
    };
    const { rows, totalRows, truncated, availability, countries } = await getGhoService()
      .queryData(queryParams, ctx)
      .catch((err: unknown) => {
        // Re-fail 404s with the typed contract reason so the recovery hint reaches the client.
        // Checking data.reason rather than err.code avoids referencing NotFound in handler
        // source (which the linter flags as a direct throw bypassing ctx.fail).
        const reason = (err as { data?: { reason?: string } } | null)?.data?.reason;
        // The rejected code is left out of the failure data on purpose: it is the
        // caller's own unpaired surrogate, and echoing it puts it back on the wire.
        if (reason === 'malformed_identifier') {
          throw ctx.fail(
            'malformed_identifier',
            'The indicator_code value cannot be encoded into a request URL — it contains an unpaired UTF-16 surrogate.',
          );
        }
        if (reason === 'invalid_query') {
          throw ctx.fail(
            'invalid_query',
            'The GHO API rejected the generated query — a supplied filter value is not a valid OData literal.',
            { indicatorCode: echoedCode },
          );
        }
        if (reason === 'indicator_not_found') {
          throw ctx.fail(
            'indicator_not_found',
            `Indicator code "${echoedCode}" not found in the GHO catalog.`,
            { indicatorCode: echoedCode },
          );
        }
        throw err;
      });

    const countryNotice = countries?.skipped.length
      ? `${countries.status === 'unavailable' ? 'WHO COUNTRY lookup was unavailable' : 'No unique WHO COUNTRY match'}. Skipped labels: ${countries.skipped.join(', ')}. ${COUNTRY_GUIDANCE}`
      : undefined;
    // Paging beyond a positive total is a successful empty page.
    const pastEnd = totalRows !== undefined && totalRows > 0 && input.offset >= totalRows;
    if (rows.length === 0 && !pastEnd) {
      if (availability === 'empty') {
        const message = `WHO reports no observations for indicator "${echoedCode}" even without filters.`;
        throw ctx.fail('indicator_empty', countryNotice ? `${message} ${countryNotice}` : message, {
          indicatorCode: echoedCode,
        });
      }
      const message =
        availability === 'unknown'
          ? `Indicator "${echoedCode}" returned no rows on this page. Its overall availability is unknown.`
          : `Indicator "${echoedCode}" returned no data for the applied filters.`;
      throw ctx.fail('no_data', countryNotice ? `${message} ${countryNotice}` : message, {
        indicatorCode: echoedCode,
      });
    }

    // Empty filters are already absent from queryParams. Use resolved codes for both echo and coverage.
    const { regionCodes, incomeGroupCodes, spatialType, spatialCodes } = queryParams;
    const countryCodes = countries?.codes ?? queryParams.countryCodes;
    const requestedCodes = countryCodes ?? regionCodes ?? incomeGroupCodes ?? spatialCodes;
    let spatialFilter: string | undefined;
    if (countryCodes) spatialFilter = `country_codes: ${countryCodes.map(wellFormed).join(',')}`;
    else if (regionCodes) spatialFilter = `region_codes: ${regionCodes.map(wellFormed).join(',')}`;
    else if (incomeGroupCodes)
      spatialFilter = `income_group_codes: ${incomeGroupCodes.map(wellFormed).join(',')}`;
    else if (spatialType)
      spatialFilter = spatialCodes
        ? `spatial_type: ${wellFormed(spatialType)}; spatial_codes: ${spatialCodes.map(wellFormed).join(',')}`
        : `spatial_type: ${wellFormed(spatialType)}`;

    const yearRange =
      input.year_from != null && input.year_to != null
        ? `${input.year_from}–${input.year_to}`
        : input.year_from != null
          ? `from ${input.year_from}`
          : input.year_to != null
            ? `to ${input.year_to}`
            : undefined;

    const nextOffset = input.offset + rows.length;
    const { sex, dim1Value, dim2Value, dim3Value, dataSource } = queryParams;

    ctx.enrich({
      appliedFilters: {
        indicatorCode: echoedCode,
        ...(spatialFilter && { spatialFilter }),
        ...(yearRange && { yearRange }),
        ...(sex && { sex }),
        ...(dim1Value && { dim1Value: wellFormed(dim1Value) }),
        ...(dim2Value && { dim2Value: wellFormed(dim2Value) }),
        ...(dim3Value && { dim3Value: wellFormed(dim3Value) }),
        ...(dataSource && { dataSource: wellFormed(dataSource) }),
        ordering: sortMode.label,
      },
      ...(totalRows === undefined
        ? {
            offset: input.offset,
            pageInfo: `offset ${input.offset}, showing ${rows.length} rows, total unknown`,
          }
        : {
            totalRows,
            totalCount: totalRows,
            offset: input.offset,
            hasMore: truncated,
            pageInfo: `offset ${input.offset}, showing ${rows.length} of ${totalRows}`,
          }),
      ...(truncated && { nextOffset }),
    });

    const notices: string[] = clampNotice ? [clampNotice] : [];
    if (countryNotice) notices.push(countryNotice);
    if (sortMode.numericOnly)
      notices.push(
        'Sorting by value excludes rows without numeric values. Use year_desc or year_asc to include them.',
      );
    for (const field of [
      'country_codes',
      'region_codes',
      'income_group_codes',
      'spatial_codes',
    ] as const) {
      if (input[field]?.length === 0) notices.push(`Ignored ${field}: the array is empty.`);
    }
    for (const field of [
      'spatial_type',
      'dim1_value',
      'dim2_value',
      'dim3_value',
      'data_source',
    ] as const) {
      if (input[field] === '') notices.push(`Ignored ${field}: the string is empty.`);
    }
    if (input.sex && input.dim1_value)
      notices.push('Ignored dim1_value because sex takes precedence.');
    if (requestedCodes && input.offset === 0 && totalRows === rows.length && truncated === false) {
      const returnedCodes = new Set(
        rows.flatMap((row) => (row.spatialDim === undefined ? [] : [row.spatialDim.toUpperCase()])),
      );
      const unmatched = requestedCodes.filter((code) => !returnedCodes.has(code.toUpperCase()));
      if (unmatched.length)
        notices.push(
          `Spatial codes with unknown code or no data for these filters: ${unmatched.map(wellFormed).join(', ')}.`,
        );
    } else if (countryCodes && countryCodes.length > 1) {
      notices.push(
        'Check country coverage across all pages, starting at offset 0. A code absent from this page may appear elsewhere.',
      );
    }
    if (totalRows === undefined) {
      notices.push(
        `WHO did not provide a consistent total. To check for more rows, try offset ${nextOffset}.`,
      );
    } else if (truncated) {
      const slice = sortMode.numericOnly
        ? `${rows.length} of ${totalRows} rows, ${sortMode.label}`
        : `the ${sortMode.slice} ${rows.length} of ${totalRows} rows`;
      const guidance = `Showing ${slice} (offset ${input.offset}). ${pageGuidance(nextOffset, limit, 'narrow the filters (year range, spatial codes)')}`;
      ctx.enrich.truncated({
        shown: rows.length,
        cap: limit,
        ceiling: MAX_PAGE_SIZE,
        guidance,
      });
      notices.push(guidance);
    } else if (pastEnd) {
      notices.push(
        `Offset ${input.offset} is at or beyond the ${totalRows} rows matching these filters; the last reachable offset is ${totalRows - 1}.`,
      );
    }
    if (notices.length) ctx.enrich.notice(notices.join(' '));

    return { rows };
  },

  format: (result) => {
    const lines: string[] = [`**Rows returned: ${result.rows.length}**`, ''];
    for (const row of result.rows) {
      const spatial = [row.spatialDimType, row.spatialDim]
        .filter((value) => value !== undefined)
        .map(escapeMarkdownInline)
        .join(' / ');
      // The parent region gets its own labelled segment. Slash-joined onto the spatial
      // group it read as a third coordinate of the row's own location instead.
      const parentParts = [
        row.parentLocation !== undefined ? escapeMarkdownInline(row.parentLocation) : undefined,
        row.parentLocationCode !== undefined
          ? `(${escapeMarkdownInline(row.parentLocationCode)})`
          : undefined,
      ].filter((value) => value !== undefined);
      const parent = parentParts.length > 0 ? ` — parent: ${parentParts.join(' ')}` : '';
      // The data-source coordinate renders like a dimension: it is what tells apart rows
      // that are otherwise identical estimates from different surveys.
      const coordinates: [type: string | undefined, value: string | undefined, label: string][] = [
        [row.dim1Type, row.dim1, 'Dim1'],
        [row.dim2Type, row.dim2, 'Dim2'],
        [row.dim3Type, row.dim3, 'Dim3'],
        [row.dataSourceDimType, row.dataSourceDim, 'DataSource'],
      ];
      const dimensions = coordinates
        .map(([type, value, fallbackLabel]) => {
          if (type === undefined && value === undefined) return '';
          const label = type === undefined ? fallbackLabel : escapeMarkdownInline(type);
          return value === undefined
            ? ` | ${label}`
            : ` | ${label}: ${escapeMarkdownInline(value)}`;
        })
        .join('');
      const displayPart =
        row.displayValue !== undefined ? ` display=${escapeMarkdownInline(row.displayValue)}` : '';
      const numericPart = row.numericValue != null ? ` numeric=${row.numericValue}` : '';
      const uncertainty =
        row.low != null && row.high != null
          ? ` [${row.low}–${row.high}]`
          : row.low != null
            ? ` [low: ${row.low}]`
            : row.high != null
              ? ` [high: ${row.high}]`
              : '';
      const comments = row.comments !== undefined ? ` — ${escapeMarkdownInline(row.comments)}` : '';
      const yearPart = row.year != null ? `**${row.year}**` : '**—**';
      const period =
        row.period !== undefined ? ` | period: ${escapeMarkdownInline(row.period)}` : '';
      lines.push(
        `- [${escapeMarkdownInline(row.indicatorCode)}] ${yearPart}${period} | ${spatial}${parent}${dimensions}${displayPart}${numericPart}${uncertainty}${comments}`,
      );
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
