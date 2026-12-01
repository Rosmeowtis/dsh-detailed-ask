/**
 * Smoke test for the client half: the composer takeover registration, the
 * pending-interaction carrier, and the answer batch the card resolves with.
 *
 * The module is a browser bundle body, so this test seeds
 * `window.__ModuleLoader__` and a React stub before importing it.
 */
import assert from 'node:assert/strict'

let exports
const react = { createElement: () => null }
globalThis.window = {
  __ModuleLoader__: {
    load({ id, factory }) {
      assert.equal(id, 'dsh-detailed-ask')
      exports = factory((specifier) => {
        assert.equal(specifier, 'react')
        return react
      })
    },
  },
}

await import('../client/index.js')

/** Build the fake client context the plugin body expects. */
function createFakeClient() {
  const registered = { dictionary: undefined, publish: undefined, listener: undefined, entry: undefined }
  const ctx = {
    locale: { register: (namespace, dictionaries) => { registered.dictionary = { namespace, dictionaries } } },
    uiSession: { registerPendingInteraction: (precedence) => {
      assert.equal(precedence({ kind: 'detailed-question', key: 'k', sessionId: 's' }), 0)
      registered.publish = (interaction, delegate) => {
        assert.equal(typeof delegate, 'function')
        registered.interaction = interaction
        registered.delegate = delegate
        return () => { registered.removed = true }
      }
      return registered.publish
    } },
    remote: { $on: (event, listener) => {
      assert.equal(event, 'user-questions/request')
      registered.listener = listener
      return () => {}
    } },
    slots: {
      inject: (key, callback) => {
        assert.equal(key, 'conversation.composer')
        callback()
      },
      register: (options, component) => {
        registered.entry = { options, component }
        return () => {}
      },
    },
    effect: (callback) => { callback(); return () => {} },
  }
  return { ctx, registered }
}

assert.deepEqual(exports.inject, ['slots', 'sessions', 'remote', 'uiSession', 'locale'])
const { ctx, registered } = createFakeClient()
exports.apply(ctx)

// Dictionaries for both baseline locales.
assert.equal(registered.dictionary.namespace, 'detailedAsk')
assert.equal(typeof registered.dictionary.dictionaries.zh.title, 'string')
assert.equal(typeof registered.dictionary.dictionaries.en.title, 'string')

// The composer entry claims only this plugin's carrier.
assert.equal(registered.entry.options.name, 'conversation.composer')
assert.equal(registered.entry.options.priority, 0)
assert.equal(registered.entry.options.locale, 'detailedAsk')
assert.equal(typeof registered.entry.component, 'function')
assert.equal(registered.entry.options.select({ pendingInteraction: undefined }), null)
assert.equal(registered.entry.options.select({ pendingInteraction: { kind: 'approval' } }), null)
const carrier = { kind: 'detailed-question', key: 'k', sessionId: 's', questions: [] }
assert.equal(registered.entry.options.select({ pendingInteraction: carrier }), carrier)

// One forwarded request becomes one published card, and its answer resolves the
// Host wait with the extra fields.
const request = {
  questions: [
    { id: 'q1', question: 'Pick one', options: [{ label: 'A' }, { label: 'B' }] },
    { id: 'q2', question: 'Anything else?' },
  ],
}
const owner = { scope: 'agent' }
const scopeOf = { 'agent': 'session-1' }
ctx.sessions = { scopeOf: (target) => scopeOf[target.scope] }
const answered = registered.listener.call(owner, request, () => assert.fail('must not delegate'))
const pending = registered.interaction
assert.equal(pending.kind, 'detailed-question')
assert.equal(pending.sessionId, 'session-1')
assert.deepEqual(pending.questions, request.questions)
assert.equal(registered.entry.options.select({ pendingInteraction: pending }), pending)

const batch = {
  answers: [
    { id: 'q1', selected: ['B'], confidence: 35, note: 'only if A is impossible' },
    { id: 'q2', selected: [] },
  ],
}
assert.equal(pending.submit(batch.answers), true)
assert.equal(pending.submit(batch.answers), false, 'a settled card refuses a second answer')
assert.deepEqual(await answered, { answers: batch.answers })
assert.equal(registered.removed, true)

// A request without a Session scope is left to the next answerer.
assert.equal(await registered.listener.call({ scope: 'none' }, request, () => 'delegated'), 'delegated')

// Cancellation and abort reject with the wire-preserved codes.
for (const end of ['cancel', 'abort']) {
  const waiting = registered.listener.call(owner, request, () => assert.fail('must not delegate'))
  const card = registered.interaction
  card[end]()
  await assert.rejects(waiting, (error) => {
    assert.equal(error.name, 'UserQuestionError')
    assert.equal(error.code, end === 'cancel' ? 'ASK_CANCELLED' : 'ASK_ABORTED')
    return true
  })
}

// Plugin teardown delegates the standing request to the next answerer.
const delegating = registered.listener.call(owner, request, () => 'delegated')
await registered.delegate()
assert.equal(await delegating, 'delegated')

console.log('client smoke test passed')
