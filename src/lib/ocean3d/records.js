import * as api from "../api.js";
import { createQuery } from "../query.js";

const PAGE_SIZE = 5000;
// Records to load per request from the user.
export const RECORD_BATCH = 20000;
const FIELDS = [
  "id",
  "decimalLongitude",
  "decimalLatitude",
  "depth",
  "minimumDepthInMeters",
  "maximumDepthInMeters",
  "scientificName",
  "date_year",
];
// Any depth filter makes the API return only records that have a depth.
const ANY_DEPTH = -100000;

export function hasDepthFilter(criteria) {
  return criteria.startdepth != null || criteria.enddepth != null;
}

export function depthCriteria(criteria) {
  return hasDepthFilter(criteria) ? criteria : { ...criteria, startdepth: ANY_DEPTH };
}

// Loads up to RECORD_BATCH records with a depth, continuing from `after`. Results
// come back ordered by record id, so a partial load is a mix of the whole selection
// rather than one dataset or region.
export async function loadRecords({ criteria, after, signal, onPage }) {
  let cursor = after;
  let loaded = 0;
  while (loaded < RECORD_BATCH) {
    const query = createQuery({ ...depthCriteria(criteria), size: PAGE_SIZE, after: cursor });
    const data = await api.occurrenceFields(query, FIELDS, signal);
    const results = data.results || [];
    loaded += results.length;
    cursor = results[results.length - 1]?.id ?? cursor;
    const done = results.length < PAGE_SIZE;
    onPage({ results, total: data.total, cursor, done });
    if (done) return;
  }
}
