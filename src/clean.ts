// Strips what agents and Orca wrap around a message, so a Turn shows only what was said. Pure: unit-tested.

/** Tags whose whole content is injected by the agent or Orca, never typed by the person. */
const BLOCK_TAGS = [
  'system-reminder',
  'SYSTEM_MESSAGE',
  'ADDITIONAL_METADATA',
  'local-command-stdout',
  'local-command-stderr',
  'local-command-caveat',
  'command-name',
  'command-message',
  'command-args',
  'environment_context',
  'user_instructions'
]
const BLOCK_RE = new RegExp(`<(${BLOCK_TAGS.join('|')})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1\\s*>`, 'gi')
/** An opening or closing block tag left without its pair. */
const LONE_TAG_RE = new RegExp(`<\\/?(?:${BLOCK_TAGS.join('|')})(?:\\s[^>]*)?>`, 'gi')
/** Tags that only wrap what the person typed: the tags go, their content stays. */
const WRAPPER_TAG_RE = /<\/?(?:USER_REQUEST|user_query|user_request)\s*>/gi

/** Bracketed notices Orca writes into a conversation: `[Orca: …]`, `[Your SOUL.md was updated …]`. */
const NOTICE_START_RE = /\[(?:Orca(?:\s+rules\s+update)?\s*:|Your\s+(?:SOUL|MEMORY)\.md\s+(?:was\s+updated|changed))/gi
/**
 * The boilerplate Orca appends to agent mail: `[Payload: …]`, `[To give this worker …]`,
 * `[Agent mail. …]`. Removed only from a mail's body: a person may well write `[Payload: v2]`.
 */
const MAIL_NOTICE_START_RE =
  /\[(?:Orca(?:\s+rules\s+update)?\s*:|Your\s+(?:SOUL|MEMORY)\.md\s+(?:was\s+updated|changed)|Payload\s*:|To\s+give\s+this\s+worker\b|Agent\s+mail\.)/gi

/** `NO_REPLY` / `NO REPLY`: an agent that chose to stay silent. */
export function isSilentReply(text: string): boolean {
  const flat = text
    .trim()
    .replace(/^[`*_"'\s]+|[`*_"'.\s]+$/g, '')
    .trim()
  return /^NO[_ ]REPLY$/i.test(flat)
}

/**
 * The end of a bracketed notice that starts at `start` (its `[`): the matching `]`, counting
 * nested brackets and skipping `<<< … >>>` quotes, which may hold brackets of their own. A notice
 * that never closes ends with its line.
 */
function noticeEnd(text: string, start: number): number {
  let depth = 0
  let i = start
  while (i < text.length) {
    if (text.startsWith('<<<', i)) {
      const close = text.indexOf('>>>', i + 3)
      if (close === -1) break
      i = close + 3
      continue
    }
    const ch = text[i]!
    if (ch === '[') depth += 1
    else if (ch === ']') {
      depth -= 1
      if (depth === 0) return i + 1
    }
    i += 1
  }
  const line = text.indexOf('\n', start)
  return line === -1 ? text.length : line
}

/**
 * A mail's body split where Orca's own notices end: the mail (with its notices) and what follows
 * the last of them, which Orca never writes. A body with no notice is all mail.
 */
function splitAfterNotices(body: string): { mail: string; after: string } {
  let end = -1
  MAIL_NOTICE_START_RE.lastIndex = 0
  for (let m = MAIL_NOTICE_START_RE.exec(body); m; m = MAIL_NOTICE_START_RE.exec(body)) {
    if (m.index < end) continue
    end = noticeEnd(body, m.index)
    MAIL_NOTICE_START_RE.lastIndex = end
  }
  if (end < 0) return { mail: body, after: '' }
  // A closing separator line is the mail's frame, not words.
  return { mail: body.slice(0, end), after: body.slice(end).replace(/^[ \t]*[─━—–\-=]{3,}[ \t]*$/gm, '') }
}

function stripNotices(text: string, start: RegExp = NOTICE_START_RE): string {
  let out = ''
  let from = 0
  start.lastIndex = 0
  for (let m = start.exec(text); m; m = start.exec(text)) {
    if (m.index < from) continue
    out += text.slice(from, m.index)
    from = noticeEnd(text, m.index)
    start.lastIndex = from
  }
  return out + text.slice(from)
}

/** `──── From: <sender> (<kind>) ────`: the header of one piece of Orca agent mail. */
const MAIL_HEADER_RE = /^[ \t]*[─━—–\-=]{2,}[ \t]*From:[ \t]*(.+?)[ \t]*\(([\w .:/-]+)\)[ \t]*[─━—–\-=]{2,}[ \t]*$/gm
const MAIL_META_RE =
  /^(?:Subject|From|To|Type|Task(?:[ -]?ID)?|Dispatch(?:[ -]?ID)?|Message[ -]?ID|Thread|Outcome|Files[ -]modified|Report[ -]path)\s*:/i

const PAYLOAD_RE = /\[Payload\s*:\s*\{/
const PAYLOAD_DISPATCH_RE = /"dispatchId"\s*:\s*"(ctx_[\w-]{1,64})"/
const PAYLOAD_TASK_RE = /"taskId"\s*:\s*"(task_[\w-]{1,64})"/

/**
 * A prompt that is one worker's `worker_done` mail and nothing else: a single mail header, no other
 * mail after it and no words of the person before it, with the dispatch and task its own
 * `[Payload: {…}]` names. Null for anything else, a bundle of several mails included.
 */
export function soloWorkerDone(text: string): { dispatchId: string | null; taskId: string | null } | null {
  const normalized = text.replace(/\r\n?/g, '\n')
  const headers = [...normalized.matchAll(MAIL_HEADER_RE)]
  if (headers.length !== 1) return null
  const header = headers[0]!
  if (header[2]!.trim() !== 'worker_done') return null
  if (cleanMessage(normalized.slice(0, header.index))) return null
  const body = normalized.slice(header.index + header[0].length)
  // Words written after the mail's payload are the person's: such a prompt is not the mail alone.
  if (cleanMessage(splitAfterNotices(body).after)) return null
  const at = body.search(PAYLOAD_RE)
  const payload = at < 0 ? '' : body.slice(at, at + 8000)
  return {
    dispatchId: PAYLOAD_DISPATCH_RE.exec(payload)?.[1] ?? null,
    taskId: PAYLOAD_TASK_RE.exec(payload)?.[1] ?? null
  }
}

/** A short name for a mail sender: Orca session ids lose their prefix and keep 8 characters. */
function senderName(raw: string): string {
  const name = raw.replace(/^orca_session_id:/i, '').trim()
  const id = /^[0-9a-f]{8}-[0-9a-f-]{20,}$/i.exec(name)
  const short = id ? name.slice(0, 8) : name
  return short.length > 40 ? `${short.slice(0, 39)}…` : short
}

/**
 * Agent mail folded to what matters: `✉ worker_done · sender: <subject>` and the first line of
 * its body, without separators, payloads and the instructions Orca appends to every mail.
 */
export function compressAgentMail(text: string): string {
  const headers = [...text.matchAll(MAIL_HEADER_RE)]
  if (!headers.length) return text
  const parts: string[] = []
  const before = text.slice(0, headers[0]!.index).trim()
  if (before) parts.push(before)
  headers.forEach((header, i) => {
    const end = i + 1 < headers.length ? headers[i + 1]!.index : text.length
    // Words after the mail's last notice (`[Payload: …]`) are the person's, not the mail's: kept whole.
    const { mail, after } = splitAfterNotices(text.slice(header.index + header[0].length, end))
    const body = stripNotices(mail, MAIL_NOTICE_START_RE)
    const added = stripNotices(after).trim()
    const lines = body
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !/^[─━—–\-=]{3,}$/.test(line))
    const subject = lines.find((line) => /^Subject\s*:/i.test(line))?.replace(/^Subject\s*:\s*/i, '') ?? ''
    const first = lines.find((line) => !MAIL_META_RE.test(line)) ?? ''
    const head = `✉ ${header[2]!.trim()} · ${senderName(header[1]!)}${subject ? `: ${subject}` : ''}`
    parts.push(first && first !== subject ? `${head}\n${first}` : head)
    if (added) parts.push(added)
  })
  return parts.join('\n')
}

/**
 * What a person or an agent actually said: injected blocks (`<system-reminder>`,
 * `<SYSTEM_MESSAGE>`, `<ADDITIONAL_METADATA>`, slash-command echoes), Orca notices (`[Orca: …]`,
 * rules and memory updates) and wrapper tags (`<USER_REQUEST>`) removed, agent mail folded to its
 * subject. Empty when nothing a person wrote is left.
 */
export function cleanMessage(text: string): string {
  if (!text) return ''
  const mail = compressAgentMail(text.replace(/\r\n?/g, '\n'))
  const stripped = stripNotices(mail.replace(BLOCK_RE, ' ')).replace(LONE_TAG_RE, '').replace(WRAPPER_TAG_RE, '\n')
  return stripped
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
