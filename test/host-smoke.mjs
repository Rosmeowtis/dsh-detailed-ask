/**
 * Smoke test for the host half: the shadowing tool definition, its argument
 * validation, and the answer projection that exposes confidence and note.
 *
 * Run with `node test/host-smoke.mjs`.
 */
import assert from 'node:assert/strict'
import { apply, inject, name } from '../index.js'

/** Capture the per-agent tool registration made through `agent/created`. */
function installFakeHost(ask) {
  let listener
  const ctx = {
    userQuestions: { ask },
    effect(callback) { callback(); return () => {} },
    on(event, registered) {
      assert.equal(event, 'agent/created')
      listener = registered
      return () => {}
    },
  }
  apply(ctx)
  let tool
  listener({ agent: { ctx: { tools: { register(definition) { tool = definition; return () => {} } } } } })
  return tool
}

assert.equal(name, 'detailed-ask')
assert.deepEqual(inject, ['tools', 'userQuestions'])

const tool = installFakeHost(async ({ questions }) => ({
  answers: questions.map(question => ({ id: question.id, selected: ['B'], custom: 'why not', confidence: 40, note: '  only after review  ' })),
}))

assert.equal(tool.name, 'ask_user_question')
assert.ok(tool.description.includes('confidence'))
assert.ok(tool.description.includes('note'))
assert.equal(tool.parameters.required[0], 'questions')
assert.equal(tool.output.schema.required[0], 'answers')

const result = await tool.execute(
  {
    questions: [
      { id: 'q1', question: 'Which one?', header: 'Pick', options: [{ label: 'A' }, { label: 'B' }], multi_select: true },
      { id: 'q2', question: 'Sure?' },
    ],
  },
  {},
)
assert.deepEqual(result, {
  answers: [
    { id: 'q1', selected: ['B'], custom: 'why not', confidence: 40, note: 'only after review' },
    { id: 'q2', selected: ['B'], custom: 'why not', confidence: 40, note: 'only after review' },
  ],
})

// A skipped answer carries no confidence/note, and out-of-range confidence is dropped.
const skipped = installFakeHost(async ({ questions }) => ({
  answers: questions.map(question => ({ id: question.id, selected: [], confidence: 140, note: '   ' })),
}))
assert.deepEqual(
  await skipped.execute({ questions: [{ id: 'a', question: 'A?' }] }, {}),
  { answers: [{ id: 'a', selected: [] }] },
)

// A legacy client answer without the extra fields still answers with an empty batch shape.
const legacy = installFakeHost(async ({ questions }) => ({
  answers: questions.map(question => ({ id: question.id, selected: ['A'] })),
}))
assert.deepEqual(
  await legacy.execute({ questions: [{ id: 'a', question: 'A?', options: [{ label: 'A' }] }] }, {}),
  { answers: [{ id: 'a', selected: ['A'] }] },
)

// Invalid arguments fail with a message the model can act on.
await assert.rejects(() => skipped.execute({}, {}), /non-empty questions array/u)
await assert.rejects(() => skipped.execute({ questions: [{ question: 'no id' }] }, {}), /questions\[0\]\.id/u)
await assert.rejects(
  () => skipped.execute({ questions: [{ id: 'a', question: 'A?', options: [{ description: 'no label' }] }] }, {}),
  /questions\[0\]\.options\[0\]\.label/u,
)

// Agents that already exist when the plugin loads are shadowed at once, so a
// live conversation picks the replacement up on its next step.
let retroTool
let retroListener
const liveAgent = { id: 'live', ctx: { tools: { register(definition) { retroTool = definition; return () => {} } } } }
apply({
  userQuestions: { ask: async () => ({ answers: [] }) },
  effect(callback) { callback(); return () => {} },
  on(_event, listener) { retroListener = listener; return () => {} },
  get(service) { return service === 'agents' ? { list: () => [liveAgent] } : undefined },
})
assert.equal(retroTool.name, 'ask_user_question')
assert.equal(retroTool.description, tool.description)
assert.equal(typeof retroListener, 'function', 'agent/created stays wired for later agents')

console.log('host smoke test passed')
