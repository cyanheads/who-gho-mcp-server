/**
 * @fileoverview Domain types for the WHO GHO OData API.
 * @module services/gho/types
 */

import { z } from '@cyanheads/mcp-ts-core';

/** Raw OData indicator entry from GET /Indicator */
export interface RawIndicator {
  IndicatorCode: string;
  IndicatorName: string;
  Language?: string;
}

/** Raw OData dimension type entry from GET /DIMENSION */
export interface RawDimension {
  Code: string;
  Title: string;
}

/** Raw OData dimension value entry from GET /DIMENSION/{code}/DimensionValues */
export interface RawDimensionValue {
  Code: string;
  Dimension?: string;
  ParentCode?: string;
  ParentDimension?: string;
  ParentTitle?: string;
  Title: string;
}

/** Raw OData IndicatorDimension entry from GET /IndicatorDimension */
export interface RawIndicatorDimension {
  Dimension: string;
  DimensionName: string;
  IndicatorCode: string;
  Language?: string;
}

/** Raw OData data row from GET /{IndicatorCode} */
export interface RawDataRow {
  Comments?: string | null;
  DataSourceDim?: string | null;
  DataSourceDimType?: string | null;
  Date?: string;
  Dim1?: string;
  Dim1Type?: string;
  Dim2?: string;
  Dim2Type?: string;
  Dim3?: string;
  Dim3Type?: string;
  High?: number | null;
  Id?: number;
  IndicatorCode: string;
  Low?: number | null;
  NumericValue?: number | null;
  ParentLocation?: string | null;
  ParentLocationCode?: string | null;
  SpatialDim?: string;
  SpatialDimType?: string;
  TimeDim?: number | null;
  TimeDimensionValue?: string | null;
  TimeDimType?: string;
  Value?: string | null;
}

/** OData envelope with an optional count */
export interface ODataEnvelope<T> {
  '@odata.count'?: number;
  '@odata.nextLink'?: string;
  value: T[];
}

/** Normalized indicator entry */
export interface Indicator {
  indicatorCode: string;
  indicatorName: string;
}

/** Normalized dimension type */
export interface Dimension {
  code: string;
  title: string;
}

/** Normalized dimension value */
export interface DimensionValue {
  code: string;
  label: string;
  parentCode?: string;
  parentDimension?: string;
  parentLabel?: string;
}

/** Normalized indicator-dimension cross-reference entry */
export interface IndicatorDimensionEntry {
  dimension: string;
  dimensionName: string;
}

/** Availability refers to all observations, independent of dimension coverage or filters. */
export const availabilitySchema = z
  .enum(['available', 'empty', 'unknown'])
  .describe(
    'Unfiltered observations. available means WHO reports rows, empty means WHO reports zero rows (use who_search_indicators for another code), and unknown means the count could not be verified.',
  );

/** Indicator identity resolved from the catalog or its dimension listing. */
export interface IndicatorMetadata extends Indicator {
  availability: z.infer<typeof availabilitySchema>;
  dimensions: IndicatorDimensionEntry[];
  dimensionsNote?: string;
}

/** Normalized data row */
export interface DataRow {
  comments?: string;
  /** Source survey or estimate code, e.g. `DATASOURCE_NLIS_312831`; absent on indicators without one. */
  dataSourceDim?: string;
  dataSourceDimType?: string;
  dim1?: string;
  dim1Type?: string;
  dim2?: string;
  dim2Type?: string;
  dim3?: string;
  dim3Type?: string;
  displayValue?: string;
  high?: number;
  indicatorCode: string;
  low?: number;
  numericValue?: number;
  /** Name of the parent WHO region; absent when the row's own spatial entity is a region or aggregate. */
  parentLocation?: string;
  /** Code of the parent WHO region; absent alongside `parentLocation`. */
  parentLocationCode?: string;
  /** WHO's time label when it carries information beyond the reporting year. */
  period?: string;
  spatialDim?: string;
  spatialDimType?: string;
  year?: number;
}

/** Parameters for querying indicator data */
export interface DataQueryParams {
  countryCodes?: string[];
  /** Full `DATASOURCE` code, sent as `DataSourceDim eq '…'`. */
  dataSource?: string;
  dim1Value?: string;
  dim2Value?: string;
  dim3Value?: string;
  includeUncertainty: boolean;
  incomeGroupCodes?: string[];
  indicatorCode: string;
  limit: number;
  /** Value rankings exclude nulls upstream so counts and offsets refer to numeric rows. */
  numericOnly?: boolean;
  /** Zero-based row offset, sent as `$skip`. */
  offset: number;
  /**
   * OData `$orderby` clause, sent on every query. Required rather than optional so
   * `$skip` can never page over an order the upstream does not guarantee; it must end
   * in a unique key (`Id`) for the ordering to be total across page boundaries.
   */
  orderBy: string;
  regionCodes?: string[];
  sex?: string;
  /** `SpatialDim` codes narrowing `spatialType`; ignored without it. */
  spatialCodes?: string[];
  /** Any upstream `SpatialDimType` (e.g. `GLOBAL`, `WORLDBANKREGION`) — a fourth spatial filter. */
  spatialType?: string;
  yearFrom?: number;
  yearTo?: number;
}
