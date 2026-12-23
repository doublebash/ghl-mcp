import { MAX_RESULT_ITEMS } from "../constants.js";

/**
 * A list result that states its own completeness.
 *
 * A bare array is dangerous here: a caller that asks for stalled deals and gets
 * back 100 of 380 has no way to know it saw a quarter of the pipeline, and will
 * happily summarise it as the whole thing. Wrapping the array forces the count
 * and the truncation flag into the response the model actually reads.
 */
export interface TruncatedList<T> {
  items: T[];
  /** How many items are being returned. */
  returned: number;
  /** How many matched in total. Null when that is not known — never a guess. */
  total: number | null;
  truncated: boolean;
  /** Present only when truncated — plain-language instruction, not just a flag. */
  note?: string;
}

export interface ListCoverage {
  limit?: number;
  /** False when matches may exist beyond `items`. Default true. */
  complete?: boolean | undefined;
  /** The upstream's own match count, when it describes this exact list. */
  total?: number | undefined;
}

export function truncateList<T>(
  items: T[],
  what: string,
  narrowingHint: string,
  { limit = MAX_RESULT_ITEMS, complete = true, total: upstreamTotal }: ListCoverage = {},
): TruncatedList<T> {
  const kept = items.slice(0, limit);
  const total = upstreamTotal ?? (complete ? items.length : null);
  const truncated = !complete || kept.length < items.length || (total ?? 0) > kept.length;
  if (!truncated) return { items: kept, returned: kept.length, total, truncated: false };

  let lead: string;
  if (total !== null) {
    lead = `Showing ${kept.length} of ${total} ${what}.`;
  } else if (kept.length === 0) {
    lead = `No ${what} in the part that was checked, but not everything was checked, so do not say there are none.`;
  } else {
    lead = `Showing ${kept.length} ${what}, and there may be more.`;
  }
  return {
    items: kept,
    returned: kept.length,
    total,
    truncated: true,
    note:
      `${lead} This is a partial list — do not describe it as complete or draw totals from it. ` +
      narrowingHint,
  };
}
