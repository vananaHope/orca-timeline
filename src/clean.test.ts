import { assert, test } from 'orca/testing'
import { cleanMessage, compressAgentMail, isSilentReply } from './clean.ts'
import { noisy } from './test-fixtures.ts'

test('clean: NO_REPLY and NO REPLY are silent replies, anything more is not', () => {
  for (const text of ['NO_REPLY', ' NO REPLY ', '`NO_REPLY`', '**NO_REPLY**', 'no_reply.', '"NO_REPLY"'])
    assert.equal(isSilentReply(text), true, text)
  for (const text of ['NO_REPLY needed here, but I fixed it', 'Reply soon', '', 'NO'])
    assert.equal(isSilentReply(text), false, text)
})

test('clean: injected blocks go and what the person typed stays', () => {
  assert.equal(
    cleanMessage(`<system-reminder>\nYou are in plan mode.\n</system-reminder>\nFix the login`),
    'Fix the login'
  )
  assert.equal(
    cleanMessage(
      '<SYSTEM_MESSAGE>Be brief</SYSTEM_MESSAGE>Ship it?<ADDITIONAL_METADATA>cursor: 3</ADDITIONAL_METADATA>'
    ),
    'Ship it?'
  )
  assert.equal(cleanMessage('<USER_REQUEST>\nReview PR #21\n</USER_REQUEST>'), 'Review PR #21')
  assert.equal(
    cleanMessage(
      '<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args></command-args>'
    ),
    ''
  )
  assert.equal(cleanMessage('<local-command-stdout>Compacted</local-command-stdout>'), '')
  assert.equal(cleanMessage('<system-reminder mode="x">a</system-reminder>  keep  '), 'keep')
  assert.equal(cleanMessage('a <system-reminder> b'), 'a  b', 'a tag left without its pair goes alone')
})

test('clean: Orca notices go, nested brackets and <<< >>> quotes included', () => {
  assert.equal(cleanMessage(noisy.orcaNotice), 'Please also update the README.')
  assert.equal(cleanMessage(noisy.rulesUpdate), 'Run the tests again.')
  assert.equal(cleanMessage('[Your SOUL.md was updated by the owner]'), '', 'a notice alone leaves nothing')
  assert.equal(cleanMessage('[Your MEMORY.md changed: 2 entries]\n\nhello'), 'hello')
  assert.equal(cleanMessage('[Orca: never closed\nreal text'), 'real text', 'an unclosed notice ends with its line')
  assert.equal(cleanMessage('Plain [brackets] stay'), 'Plain [brackets] stay')
})

test('clean: agent mail folds to its kind, sender, subject and first line', () => {
  assert.equal(compressAgentMail('no mail here'), 'no mail here')
  assert.equal(
    cleanMessage(noisy.workerDone),
    '✉ worker_done · 1a2b3c4d: Session timeline redesign done\nAll checks pass; nothing left.'
  )
  const two = cleanMessage(`${noisy.workerDone}\n${noisy.question}`)
  assert.deepEqual(two.split('\n'), [
    '✉ worker_done · 1a2b3c4d: Session timeline redesign done',
    'All checks pass; nothing left.',
    '✉ question · coordinator: Which port?',
    'Should the dev server use 5173 or 3000?'
  ])
  assert.ok(!/Payload|To give this worker|Agent mail\.|────/.test(two), 'no boilerplate left')
})

test('clean: mail boilerplate goes only inside agent mail; a person may write [Payload: v2]', () => {
  assert.equal(cleanMessage('Bump the schema to [Payload: v2] please'), 'Bump the schema to [Payload: v2] please')
  assert.equal(cleanMessage('Tell me about [Agent mail. formats]'), 'Tell me about [Agent mail. formats]')
  const mail = compressAgentMail(noisy.workerDone)
  assert.ok(!/Payload|To give this worker|Agent mail/.test(mail), mail)
  assert.equal(cleanMessage('[Orca: rules reloaded] Fix the bug'), 'Fix the bug')
})
