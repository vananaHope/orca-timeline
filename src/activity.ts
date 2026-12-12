// What an agent's tool calls say about its work, read passively from the transcript: its to-do
// checklist, the files it wrote, the question it asks. Pure: unit-tested.
import type { Progress, ProgressStep, QuestionOption, StepStatus } from './protocol.ts'
import { redact } from './redact.ts'

/** Steps a checklist keeps, and how long each step's text may be. */
export const MAX_STEPS = 60
export const MAX_STEP_CHARS = 200
const MAX_QUESTION_CHARS = 600
const MAX_OPTIONS = 8

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** Step, question and option text as shown: secrets masked before it is cut, on one line. */
function cut(value: string, max: number): string {
  const flat = redact(value).replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** Tool input as an object: Codex hands arguments over as a JSON string. */
export function toolInput(input: unknown): Record<string, unknown> | null {
  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (!trimmed.startsWith('{')) return null
    try {
      return record(JSON.parse(trimmed))
    } catch {
      return null
    }
  }
  return record(input)
}

/** A step status in any agent's words; `removed` for a deleted or cancelled step. */
export function normalizeStatus(raw: unknown): StepStatus | 'removed' {
  if (raw === true) return 'done'
  if (typeof raw !== 'string') return 'pending'
  const s = raw.toLowerCase().replace(/[\s-]+/g, '_')
  if (/^(completed?|done|finished|success(ful)?|succeeded|checked)$/.test(s)) return 'done'
  if (/^(in_progress|active|running|doing|started|working|current)$/.test(s)) return 'in_progress'
  if (/^(blocked|failed|failure|error|stuck)$/.test(s)) return 'blocked'
  if (/^(deleted|cancel+ed|removed|skipped|obsolete)$/.test(s)) return 'removed'
  return 'pending'
}

const STEP_TEXT_KEYS = ['content', 'step', 'title', 'text', 'description', 'subject', 'name', 'task'] as const
const STEP_LIST_KEYS = ['todos', 'plan', 'steps', 'items', 'tasks', 'checklist'] as const

function stepOf(value: unknown): (ProgressStep & { removed?: boolean }) | null {
  if (typeof value === 'string') return value.trim() ? { text: cut(value, MAX_STEP_CHARS), status: 'pending' } : null
  const item = record(value)
  if (!item) return null
  const label = STEP_TEXT_KEYS.map((k) => text(item[k])).find(Boolean)
  if (!label) return null
  const raw = item.status ?? item.state ?? (item.done === true || item.completed === true ? 'done' : undefined)
  const status = normalizeStatus(raw)
  if (status === 'removed') return { text: cut(label, MAX_STEP_CHARS), status: 'pending', removed: true }
  return { text: cut(label, MAX_STEP_CHARS), status }
}

/** A tool call that touches the checklist: a whole new list, one created task, or one task updated. */
export type ProgressEvent =
  | { kind: 'replace'; steps: ProgressStep[] }
  | { kind: 'create'; text: string; status: StepStatus; id: string | null; callId?: string }
  | { kind: 'update'; id: string; status: StepStatus | 'removed' | null; text: string | null }

const LIST_TOOL_RE = /todo|plan|steps?$|checklist|task_?list/i

/**
 * The checklist change a tool call makes: Claude Code's `TodoWrite` (and `TaskCreate` /
 * `TaskUpdate`), Codex's `update_plan`, and any other to-do tool that sends its whole list.
 */
export function progressEvent(name: string, rawInput: unknown): ProgressEvent | null {
  const input = toolInput(rawInput)
  if (!input) return null
  if (/^TaskCreate$/i.test(name)) {
    const label = text(input.subject) ?? text(input.title) ?? text(input.description)
    if (!label) return null
    const status = normalizeStatus(input.status)
    return {
      kind: 'create',
      text: cut(label, MAX_STEP_CHARS),
      status: status === 'removed' ? 'pending' : status,
      id: text(input.taskId) ?? text(input.id)
    }
  }
  if (/^TaskUpdate$/i.test(name)) {
    const id = text(String(input.taskId ?? input.id ?? ''))
    if (!id) return null
    return {
      kind: 'update',
      id,
      status: input.status === undefined ? null : normalizeStatus(input.status),
      text: text(input.subject) ? cut(text(input.subject)!, MAX_STEP_CHARS) : null
    }
  }
  if (!LIST_TOOL_RE.test(name)) return null
  const list = STEP_LIST_KEYS.map((k) => input[k]).find(Array.isArray) as unknown[] | undefined
  if (!list) return null
  const steps = list
    .map(stepOf)
    .filter((s): s is ProgressStep & { removed?: boolean } => s !== null && !s.removed)
    .map(({ text: t, status }) => ({ text: t, status }))
  return { kind: 'replace', steps }
}

/**
 * The id of the task a `TaskCreate` result reports: `{ task: { id } }`, `{ taskId }`, or text such
 * as `Task #3 created successfully`. Null when it names none.
 */
export function createdTaskId(output: unknown): string | null {
  const fromRecord = (value: unknown): string | null => {
    const r = toolInput(value)
    if (!r) return null
    const task = record(r.task)
    const id = task?.id ?? task?.taskId ?? r.taskId ?? r.task_id ?? r.id
    if (typeof id === 'string' && id.trim()) return id.trim()
    if (typeof id === 'number' && Number.isFinite(id)) return String(id)
    return null
  }
  const found = fromRecord(output)
  if (found) return found
  if (Array.isArray(output)) {
    for (const part of output) {
      const id = createdTaskId(record(part)?.text ?? part)
      if (id) return id
    }
    return null
  }
  if (typeof output !== 'string') return null
  const m =
    /\btask\s*#?\s*([\w-]{1,64})\s+(?:was\s+)?created\b/i.exec(output) ??
    /"(?:taskId|task_id)"\s*:\s*"?([\w-]{1,64})/.exec(output)
  return m ? m[1]! : null
}

/** Keeps the newest checklist as tool calls change it. */
export class ProgressTracker {
  private steps: (ProgressStep & { id: string; removed: boolean; fallbackId?: string })[] = []
  private created = 0
  private at = 0
  private seen = false

  apply(event: ProgressEvent, at: number): void {
    this.seen = true
    this.at = Math.max(this.at, at)
    if (event.kind === 'replace') {
      this.steps = event.steps.map((s, i) => ({ ...s, id: `r${i}`, removed: false }))
      this.created = 0
      return
    }
    if (event.kind === 'create') {
      this.created += 1
      const fallbackId = String(this.created)
      // Created by a call whose result is still to come: the step goes by the call until then.
      if (event.callId && !event.id) {
        this.steps.push({
          text: event.text,
          status: event.status,
          id: `call:${event.callId}`,
          removed: false,
          fallbackId
        })
      } else this.steps.push({ text: event.text, status: event.status, id: event.id ?? fallbackId, removed: false })
      return
    }
    const step = this.steps.find((s) => s.id === event.id)
    if (!step) return
    if (event.status === 'removed') step.removed = true
    else if (event.status) step.status = event.status
    if (event.text) step.text = event.text
  }

  /**
   * A `TaskCreate` call ended: the step takes the id its result reports (the count of tasks
   * created so far only when it reports none), or goes when the call failed.
   */
  settle(callId: string, ok: boolean, taskId: string | null): void {
    const index = this.steps.findIndex((s) => s.id === `call:${callId}`)
    if (index < 0) return
    const step = this.steps[index]!
    if (!ok) {
      this.steps.splice(index, 1)
      return
    }
    step.id = taskId ?? step.fallbackId ?? step.id
    delete step.fallbackId
  }

  snapshot(): Progress | null {
    if (!this.seen) return null
    const steps = this.steps.filter((s) => !s.removed).map(({ text: t, status }) => ({ text: t, status }))
    if (!steps.length) return null
    const counts: Record<StepStatus, number> = { done: 0, in_progress: 0, blocked: 0, pending: 0 }
    for (const step of steps) counts[step.status] += 1
    const done = counts.done
    return {
      steps: steps.slice(0, MAX_STEPS),
      done,
      total: steps.length,
      percent: Math.round((done / steps.length) * 100),
      updatedAt: this.at,
      counts
    }
  }
}

/** A file a tool call wrote or edited, as the tool named it. */
export type FileTouch = { path: string; kind: 'write' | 'edit' | 'delete' }

const PATH_KEYS = ['file_path', 'filePath', 'path', 'TargetFile', 'target_file', 'AbsolutePath', 'notebook_path']
const WRITE_TOOL_RE = /^(Write|write_to_file|write_file|create_file|CreateFile|save_file)$/i
const EDIT_TOOL_RE =
  /^(Edit|MultiEdit|NotebookEdit|edit_file|str_replace_editor|str_replace_based_edit_tool|replace_file_content|multi_replace_file_content|replace_in_file|insert_edit_into_file)$/i
const PATCH_LINE_RE = /^\*\*\* (Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm

/** Files named by an `apply_patch` patch (`*** Update File: src/a.ts`). */
export function patchFiles(patch: string): FileTouch[] {
  const out: FileTouch[] = []
  for (const m of patch.matchAll(PATCH_LINE_RE)) {
    if (m[3]) out.push({ path: m[3].trim(), kind: 'write' })
    else out.push({ path: m[2]!.trim(), kind: m[1] === 'Add' ? 'write' : m[1] === 'Delete' ? 'delete' : 'edit' })
  }
  return out
}

/** Files a Codex `FileChange` item lists: `{ changes: { <path>: { type } } }` or `[{ path, kind }]`. */
export function fileChangeFiles(item: unknown): FileTouch[] {
  const changes = record(item)?.changes
  const kindOf = (value: unknown): FileTouch['kind'] => {
    const raw = record(value)
    const type = String(raw?.type ?? raw?.kind ?? value ?? '').toLowerCase()
    return /add|create/.test(type) ? 'write' : /delete|remove/.test(type) ? 'delete' : 'edit'
  }
  if (Array.isArray(changes)) {
    return changes.map((c) => ({ path: text(record(c)?.path) ?? '', kind: kindOf(c) })).filter((f) => f.path)
  }
  const map = record(changes)
  return map ? Object.entries(map).map(([path, value]) => ({ path, kind: kindOf(value) })) : []
}

/** Files a tool call wrote or edited: Claude Code, Codex and Antigravity file tools. */
export function fileTouches(name: string, rawInput: unknown): FileTouch[] {
  if (/^apply_patch$/i.test(name)) {
    if (typeof rawInput === 'string' && !rawInput.trim().startsWith('{')) return patchFiles(rawInput)
    const input = toolInput(rawInput)
    const patch = text(input?.input) ?? text(input?.patch)
    if (patch) return patchFiles(patch)
    return fileChangeFiles(input)
  }
  const write = WRITE_TOOL_RE.test(name)
  if (!write && !EDIT_TOOL_RE.test(name)) return []
  const input = toolInput(rawInput)
  if (!input) return []
  const path = PATH_KEYS.map((k) => text(input[k])).find(Boolean)
  return path ? [{ path, kind: write ? 'write' : 'edit' }] : []
}

/** A question a tool call asks the person, with its choices. */
export type AskedQuestion = { question: string; options: QuestionOption[]; more: number }

const QUESTION_KEYS = ['question', 'message', 'Message', 'prompt', 'text', 'body'] as const
const RECOMMENDED_RE = /\brecommended\b|추천|권장/i

function optionsOf(value: unknown): QuestionOption[] {
  if (!Array.isArray(value)) return []
  return value
    .map((o): QuestionOption | null => {
      if (typeof o === 'string') return { label: cut(o, 200), description: null, recommended: RECOMMENDED_RE.test(o) }
      const r = record(o)
      const label = text(r?.label) ?? text(r?.title) ?? text(r?.value)
      if (!label) return null
      const description = text(r?.description)
      return {
        label: cut(label, 200),
        description: description ? cut(description, 400) : null,
        recommended: r?.recommended === true || RECOMMENDED_RE.test(label)
      }
    })
    .filter((o): o is QuestionOption => o !== null)
    .slice(0, MAX_OPTIONS)
}

/**
 * The question a question tool asks: Claude Code's `AskUserQuestion` and Codex's
 * `request_user_input` (`{ questions: [{ question, options }] }`), or a plain `{ question }`.
 */
export function askedQuestion(rawInput: unknown): AskedQuestion | null {
  const input = toolInput(rawInput)
  if (!input)
    return typeof rawInput === 'string' && rawInput.trim()
      ? { question: cut(rawInput, MAX_QUESTION_CHARS), options: [], more: 0 }
      : null
  const list = Array.isArray(input.questions) ? input.questions.map(record).filter(Boolean) : []
  const first = (list[0] as Record<string, unknown> | undefined) ?? input
  const question = QUESTION_KEYS.map((k) => text(first[k])).find(Boolean) ?? text(first.header)
  if (!question) return null
  return {
    question: cut(question, MAX_QUESTION_CHARS),
    options: optionsOf(first.options ?? first.choices),
    more: Math.max(0, list.length - 1)
  }
}
