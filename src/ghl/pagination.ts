export interface ScanPage<T> {
  items: T[];
  /** The upstream's own match count, when it gives one. */
  total?: number | undefined;
  /** The upstream says this is the last page. */
  last?: boolean;
}

export interface ScanResult<T> {
  items: T[];
  /** False when we stopped early, so matches may exist that nobody looked at. */
  complete: boolean;
  total?: number;
}

export interface ScanOptions<T> {
  keyOf: (item: T) => string | undefined;
  /** Stop once this many records are collected. */
  maxItems: number;
  /** Stop after this many requests: a small page size must not eat the subrequest budget. */
  maxPages: number;
}

/**
 * Walk a paginated endpoint to its end or to our budget, and say which it was.
 *
 * A short page is not taken as the last one, because an upstream may cap the page
 * size below what was asked for. Repeated records are dropped, and a page with
 * nothing new stops the walk: that means the upstream ignored the paging request.
 */
export async function scanPages<T>(
  fetchPage: (page: number, offset: number) => Promise<ScanPage<T>>,
  { keyOf, maxItems, maxPages }: ScanOptions<T>,
): Promise<ScanResult<T>> {
  const items: T[] = [];
  const seen = new Set<string>();
  let total: number | undefined;
  let offset = 0;
  let complete = false;

  for (let page = 1; page <= maxPages && items.length < maxItems; page += 1) {
    const result = await fetchPage(page, offset);
    total = result.total ?? total;
    offset += result.items.length;

    let added = 0;
    for (const item of result.items) {
      const key = keyOf(item);
      if (key !== undefined && seen.has(key)) continue;
      if (key !== undefined) seen.add(key);
      items.push(item);
      added += 1;
    }

    if (result.items.length === 0 || result.last === true) {
      complete = true;
      break;
    }
    if (total !== undefined && items.length >= total) {
      complete = true;
      break;
    }
    if (added === 0) break;
  }

  const kept = items.slice(0, maxItems);
  return {
    items: kept,
    complete: complete && kept.length === items.length,
    ...(total !== undefined ? { total } : {}),
  };
}
