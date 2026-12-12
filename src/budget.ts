// Answers to the panel stay well under plugin.request's 1 MiB limit: lists are cut into pages by
// their UTF-8 JSON size.

/** Most bytes of JSON one answer carries: half of the 1 MiB limit, for a wide margin. */
export const ANSWER_BUDGET_BYTES = 512 * 1024

export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8')
}

/** A copy with every string cut to `maxChars` and every array to `maxItems`, at any depth. */
function shrink(value: unknown, maxChars: number, maxItems: number): unknown {
  if (typeof value === 'string')
    return value.length > maxChars ? `${value.slice(0, Math.max(0, maxChars - 1))}…` : value
  if (Array.isArray(value)) return value.slice(0, maxItems).map((v) => shrink(v, maxChars, maxItems))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shrink(v, maxChars, maxItems)]))
  }
  return value
}

/**
 * `value` itself when its JSON fits `budget`; otherwise a copy cut down (long text, notes and
 * lists shortened, more and more) until it does. One item can never fill an answer by itself.
 */
export function fitItem<T>(value: T, budget: number): T {
  if (jsonBytes(value) <= budget) return value
  for (let chars = 16_384, items = 256; chars >= 8; chars = Math.floor(chars / 4), items = Math.max(1, items >> 2)) {
    const cut = shrink(value, chars, items) as T
    if (jsonBytes(cut) <= budget) return cut
  }
  return shrink(value, 8, 0) as T
}

/**
 * The last check on a whole answer: `value` when its JSON fits `budget`, else a copy cut down to
 * fit (`fitItem`). Each part of an answer has its own budget already; this holds whatever they add up to.
 */
export function within<T>(value: T, budget = ANSWER_BUDGET_BYTES): T {
  return jsonBytes(value) <= budget ? value : fitItem(value, budget)
}

/**
 * The newest items of `items[0, before)` (oldest first) whose JSON fits `budget`, as a slice
 * `[start, before)`; `start` is the cursor for the page before it. At least one item, so paging
 * always moves; an item larger than the whole budget is cut down to fit (`fitItem`).
 */
export function pageBackward<T>(
  items: readonly T[],
  before: number | null | undefined,
  budget: number
): { page: T[]; start: number } {
  const end = Math.max(0, Math.min(items.length, before ?? items.length))
  const page: T[] = []
  let start = end
  let used = 2
  while (start > 0) {
    // An item too large for any answer is cut to fit one; an item that does not fit what is left waits for the next page.
    const item = fitItem(items[start - 1]!, budget - 3)
    const size = jsonBytes(item) + 1
    if (used + size > budget && page.length) break
    page.push(item)
    used += size
    start -= 1
  }
  return { page: page.reverse(), start }
}

/** The items of `items[cursor, ...)` whose JSON fits `budget`; `next` is the cursor after them, or null at the end. */
export function pageForward<T>(
  items: readonly T[],
  cursor: number | null | undefined,
  budget: number
): { page: T[]; next: number | null } {
  const start = Math.max(0, Math.min(items.length, cursor ?? 0))
  const page: T[] = []
  let end = start
  let used = 2
  while (end < items.length) {
    const item = fitItem(items[end]!, budget - 3)
    const size = jsonBytes(item) + 1
    if (used + size > budget && page.length) break
    page.push(item)
    used += size
    end += 1
  }
  return { page, next: end < items.length ? end : null }
}
