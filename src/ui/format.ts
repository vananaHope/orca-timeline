// Time formatting shared by the panel and the compare editor. Pure: unit-tested in Node.

export function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

export function clock(ms: number): string {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function dayKey(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `Today`, `Yesterday`, or `Wed, Dec 9` (with the year when it is not this year). */
export function dayLabel(ms: number, now: number): string {
  if (dayKey(ms) === dayKey(now)) return 'Today'
  if (dayKey(ms) === dayKey(now - 86_400_000)) return 'Yesterday'
  const d = new Date(ms)
  const year = d.getFullYear() === new Date(now).getFullYear() ? '' : `, ${d.getFullYear()}`
  return `${WEEKDAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}${year}`
}

/** `1h 2m`, `45m`, `2d 3h`, `30s`. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`
}

/** `just now`, `5m ago`, `2h ago`, `3d ago`. */
export function ago(ms: number, now: number): string {
  const diff = now - ms
  if (diff < 45_000) return 'just now'
  return `${duration(diff).split(' ')[0]} ago`
}

/** `Dec 12, 11:55` (today: `11:55`). */
export function stamp(ms: number, now: number): string {
  if (dayKey(ms) === dayKey(now)) return clock(ms)
  const d = new Date(ms)
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${clock(ms)}`
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}
