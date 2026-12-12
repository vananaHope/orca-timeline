import { assert, test } from 'orca/testing'
import { fakeSecrets } from './test-fixtures.ts'
import {
  askedQuestion,
  createdTaskId,
  fileChangeFiles,
  fileTouches,
  MAX_STEPS,
  normalizeStatus,
  patchFiles,
  progressEvent,
  ProgressTracker
} from './activity.ts'

test('progress: status words of every agent', () => {
  assert.equal(normalizeStatus('completed'), 'done')
  assert.equal(normalizeStatus('Done'), 'done')
  assert.equal(normalizeStatus(true), 'done')
  assert.equal(normalizeStatus('in_progress'), 'in_progress')
  assert.equal(normalizeStatus('in-progress'), 'in_progress')
  assert.equal(normalizeStatus('blocked'), 'blocked')
  assert.equal(normalizeStatus('failed'), 'blocked')
  assert.equal(normalizeStatus('cancelled'), 'removed')
  assert.equal(normalizeStatus('deleted'), 'removed')
  assert.equal(normalizeStatus('not_started'), 'pending')
  assert.equal(normalizeStatus(undefined), 'pending')
})

test('progress: the newest whole list wins; a session without one has none', () => {
  const tracker = new ProgressTracker()
  assert.equal(tracker.snapshot(), null)
  tracker.apply(progressEvent('TodoWrite', { todos: [{ content: 'a', status: 'pending' }] })!, 1)
  tracker.apply(
    progressEvent('TodoWrite', {
      todos: [
        { content: 'a', status: 'completed' },
        { content: 'b', status: 'completed' },
        { content: 'c', status: 'in_progress' },
        { content: 'd', status: 'pending' }
      ]
    })!,
    2
  )
  const snap = tracker.snapshot()!
  assert.equal(snap.total, 4)
  assert.equal(snap.done, 2)
  assert.equal(snap.percent, 50)
  assert.equal(snap.updatedAt, 2)
  tracker.apply(progressEvent('TodoWrite', { todos: [] })!, 3)
  assert.equal(tracker.snapshot(), null, 'an emptied list shows nothing')
})

test('progress: TaskCreate and TaskUpdate build the list step by step', () => {
  const tracker = new ProgressTracker()
  tracker.apply(progressEvent('TaskCreate', { subject: 'Read', description: 'x' })!, 1)
  tracker.apply(progressEvent('TaskCreate', { subject: 'Write' })!, 2)
  tracker.apply(progressEvent('TaskCreate', { subject: 'Drop me' })!, 3)
  tracker.apply(progressEvent('TaskUpdate', { taskId: '1', status: 'completed' })!, 4)
  tracker.apply(progressEvent('TaskUpdate', { taskId: 2, status: 'in_progress', subject: 'Write it' })!, 5)
  tracker.apply(progressEvent('TaskUpdate', { taskId: '3', status: 'deleted' })!, 6)
  assert.deepEqual(tracker.snapshot()?.steps, [
    { text: 'Read', status: 'done' },
    { text: 'Write it', status: 'in_progress' }
  ])
})

test('progress: update_plan as a JSON string, update_steps, and other tools ignored', () => {
  const plan = progressEvent('update_plan', JSON.stringify({ plan: [{ step: 'one', status: 'completed' }] }))
  assert.deepEqual(plan, { kind: 'replace', steps: [{ text: 'one', status: 'done' }] })
  const steps = progressEvent('update_steps', { steps: [{ title: 't', status: 'blocked' }, 'plain step'] })
  assert.deepEqual(steps, {
    kind: 'replace',
    steps: [
      { text: 't', status: 'blocked' },
      { text: 'plain step', status: 'pending' }
    ]
  })
  assert.equal(progressEvent('ExitPlanMode', { plan: '# a markdown plan' }), null)
  assert.equal(progressEvent('Bash', { command: 'ls' }), null)
  assert.equal(progressEvent('update_plan', 'not json'), null)
  const long = progressEvent('TodoWrite', {
    todos: Array.from({ length: 100 }, (_, i) => ({ content: 'x'.repeat(500) + i, status: 'pending' }))
  })!
  const tracker = new ProgressTracker()
  tracker.apply(long, 1)
  const snap = tracker.snapshot()!
  assert.equal(snap.total, 100)
  assert.equal(snap.steps.length, MAX_STEPS)
  assert.ok(snap.steps.every((s) => s.text.length <= 200))
})

test('files: Claude, Codex and Antigravity write and edit tools', () => {
  assert.deepEqual(fileTouches('Write', { file_path: '/w/a.md' }), [{ path: '/w/a.md', kind: 'write' }])
  assert.deepEqual(fileTouches('MultiEdit', { file_path: 'b.ts', edits: [] }), [{ path: 'b.ts', kind: 'edit' }])
  assert.deepEqual(fileTouches('NotebookEdit', { notebook_path: 'n.ipynb' }), [{ path: 'n.ipynb', kind: 'edit' }])
  assert.deepEqual(fileTouches('replace_file_content', { TargetFile: 'C:\\w\\c.ts' }), [
    { path: 'C:\\w\\c.ts', kind: 'edit' }
  ])
  assert.deepEqual(fileTouches('write_file', JSON.stringify({ path: 'd.txt' })), [{ path: 'd.txt', kind: 'write' }])
  assert.deepEqual(fileTouches('Read', { file_path: '/w/a.md' }), [], 'reading writes nothing')
  assert.deepEqual(fileTouches('Write', { content: 'no path' }), [])
  const patch = '*** Begin Patch\n*** Update File: a.ts\n*** Move to: b.ts\n*** Delete File: c.ts\n*** End Patch'
  assert.deepEqual(patchFiles(patch), [
    { path: 'a.ts', kind: 'edit' },
    { path: 'b.ts', kind: 'write' },
    { path: 'c.ts', kind: 'delete' }
  ])
  assert.deepEqual(fileTouches('apply_patch', JSON.stringify({ input: patch })).length, 3)
  assert.deepEqual(fileChangeFiles({ changes: { 'x.ts': { type: 'add' }, 'y.ts': { type: 'update' } } }), [
    { path: 'x.ts', kind: 'write' },
    { path: 'y.ts', kind: 'edit' }
  ])
  assert.deepEqual(fileChangeFiles({ changes: [{ path: 'z.ts', kind: 'delete' }] }), [{ path: 'z.ts', kind: 'delete' }])
})

test('questions: AskUserQuestion, request_user_input and plain questions', () => {
  const claude = askedQuestion({
    questions: [
      { question: 'Q1?', options: [{ label: 'A (Recommended)', description: 'd' }, { label: 'B' }] },
      { question: 'Q2?', options: [] }
    ]
  })
  assert.deepEqual(claude, {
    question: 'Q1?',
    options: [
      { label: 'A (Recommended)', description: 'd', recommended: true },
      { label: 'B', description: null, recommended: false }
    ],
    more: 1
  })
  const codex = askedQuestion(
    JSON.stringify({
      questions: [
        { id: 'q', header: 'Port', question: 'Which port?', options: [{ label: '5173', description: '추천' }] }
      ]
    })
  )
  assert.equal(codex?.question, 'Which port?')
  assert.equal(codex?.options[0]?.label, '5173')
  assert.equal(askedQuestion({ message: 'Approve?' })?.question, 'Approve?')
  assert.equal(askedQuestion({})?.question ?? null, null)
})

test('progress: a checklist longer than the steps carried still counts every status', () => {
  const tracker = new ProgressTracker()
  const steps = Array.from({ length: 100 }, (_, i) => ({
    content: `step ${i}`,
    status: i < 70 ? 'completed' : i < 90 ? 'pending' : 'in_progress'
  }))
  tracker.apply(progressEvent('TodoWrite', { todos: steps })!, 1)
  const snap = tracker.snapshot()!
  assert.equal(snap.steps.length, MAX_STEPS)
  assert.deepEqual(snap.counts, { done: 70, in_progress: 10, blocked: 0, pending: 20 })
})

test('progress: TaskCreate results name the task id in any of their shapes', () => {
  assert.equal(createdTaskId('Task #7 created successfully: Write it'), '7')
  assert.equal(createdTaskId([{ type: 'text', text: 'Task 3 was created' }]), '3')
  assert.equal(createdTaskId({ task: { id: '12', subject: 'x' } }), '12')
  assert.equal(createdTaskId([{ task: { id: 4 } }, 'ok']), '4')
  assert.equal(createdTaskId(JSON.stringify({ taskId: 'abc-1' })), 'abc-1')
  assert.equal(createdTaskId('ok'), null)
  assert.equal(createdTaskId(undefined), null)
})

test('progress: a step created by a call waits for its id, then takes it; a failed call drops it', () => {
  const tracker = new ProgressTracker()
  tracker.apply({ kind: 'create', text: 'A', status: 'pending', id: null, callId: 'c1' }, 1)
  tracker.apply({ kind: 'create', text: 'B', status: 'pending', id: null, callId: 'c2' }, 1)
  tracker.apply({ kind: 'create', text: 'C', status: 'pending', id: null, callId: 'c3' }, 1)
  tracker.settle('c1', true, '40')
  tracker.settle('c2', false, null)
  tracker.settle('c3', true, null)
  tracker.apply({ kind: 'update', id: '40', status: 'done', text: null }, 2)
  tracker.apply({ kind: 'update', id: '3', status: 'in_progress', text: null }, 2)
  assert.deepEqual(tracker.snapshot()?.steps, [
    { text: 'A', status: 'done' },
    { text: 'C', status: 'in_progress' }
  ])
})

test('progress and questions: secrets in step and question text are masked', () => {
  const token = fakeSecrets.githubToken()
  const event = progressEvent('TodoWrite', { todos: [{ content: `Rotate ${token}`, status: 'pending' }] })
  assert.ok(event?.kind === 'replace' && !event.steps[0]!.text.includes(token))
  const asked = askedQuestion({ question: `Use ${token}?`, options: [`Yes, ${token}`] })
  assert.ok(asked && !asked.question.includes(token) && !asked.options[0]!.label.includes(token))
})
