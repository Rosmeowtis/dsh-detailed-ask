/**
 * Smoke test for the client half: the composer takeover registration, the
 * pending-interaction carrier, the answer batch the card resolves with, and one
 * render pass of the pager card.
 *
 * The module is a browser bundle body, so this test seeds
 * `window.__ModuleLoader__` and a minimal React stub before importing it.
 */
import assert from 'node:assert/strict'

/** Hook slots for one component render pass; reset before each component call. */
const hooks = { slots: [], cursor: 0 }

function resetHooks() {
  hooks.slots = []
  hooks.cursor = 0
}

const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
  useState(initial) {
    const slot = hooks.cursor++
    hooks.slots[slot] ??= { value: initial }
    return [hooks.slots[slot].value, (next) => { hooks.slots[slot].value = next }]
  },
  useEffect() { hooks.cursor++ },
  useRef(initial) {
    const slot = hooks.cursor++
    hooks.slots[slot] ??= { current: initial }
    return hooks.slots[slot]
  },
}

let exports
globalThis.window = {
  __ModuleLoader__: {
    load({ id, factory }) {
      assert.equal(id, 'dsh-detailed-ask')
      exports = factory((specifier) => {
        assert.equal(specifier, 'react')
        return React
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

/* ------------------------------------------------------------ render pass */

const zh = registered.dictionary.dictionaries.zh
const t = (key, params = {}) => String(zh[key] ?? key).replace(/\{(\w+)\}/g, (_match, name) => String(params[name]))

/** Materialize function components once, then return the plain element tree. */
function renderTree(node) {
  if (node === null || node === undefined || node === false) return null
  if (Array.isArray(node)) return node.map(renderTree)
  if (typeof node !== 'object') return node
  if (typeof node.type === 'function') {
    resetHooks()
    return renderTree(node.type(node.props))
  }
  return { type: node.type, props: node.props, children: node.children.map(renderTree).flat() }
}

/** Collect every element of one tree. */
function collect(node, found = []) {
  if (node === null || node === undefined || Array.isArray(node)) {
    if (Array.isArray(node)) node.forEach(child => collect(child, found))
    return found
  }
  if (typeof node !== 'object') return found
  found.push(node)
  node.children.forEach(child => collect(child, found))
  return found
}

/** Every rendered element carrying one class name. */
function byClass(tree, className) {
  return collect(tree).filter(element => element.props?.className === className)
}

/** Text of the first element with one class name. */
function textOf(tree, className) {
  const [element] = byClass(tree, className)
  assert.ok(element, `missing .${className}`)
  return element.children.filter(child => typeof child === 'string').join('')
}

const pagerCard = {
  kind: 'detailed-question',
  key: 'pager',
  sessionId: 'session-1',
  questions: [
    { id: 'a', question: 'Question A', options: [{ label: 'A1' }, { label: 'A2 (Recommended)' }] },
    { id: 'b', question: 'Question B', multiSelect: true, options: [{ label: 'B1' }, { label: 'B2' }] },
    { id: 'c', question: 'Question C' },
  ],
}
const tree = renderTree(registered.entry.component({ matched: pagerCard, t }))

// One question at a time, with a counter, two arrows, and one dot per question.
assert.equal(byClass(tree, 'da-question').length, 1, 'the pager shows one question')
assert.equal(textOf(tree, 'da-prompt'), 'Question A')
assert.equal(textOf(tree, 'da-counter'), '第 1 / 3 题')
// Only a FIRST marked choice preselects a single-select question, so all three
// questions here still need the user.
assert.equal(textOf(tree, 'da-status'), '还有 3 题未作答，可以作答或逐题跳过')
assert.equal(byClass(tree, 'da-arrow').length, 2)
assert.equal(byClass(tree, 'da-dot').length, 3)
assert.equal(byClass(tree, 'da-dot')[0].props['data-current'], 'true')
assert.equal(byClass(tree, 'da-dot')[1].props['data-state'], 'unanswered')
// The recommendation suffix is display-only; the answer value keeps it.
const labels = byClass(tree, 'da-option-label').map(element => element.children.filter(child => typeof child === 'string').join(''))
assert.deepEqual(labels, ['A1', 'A2'])
assert.equal(byClass(tree, 'da-recommended').length, 1)

// The submit control stays available and navigates to the first open question
// (this card has two unanswered ones) instead of being disabled.
const submit = byClass(tree, 'da-button').find(element => element.children.includes('提交回答'))
assert.ok(submit, 'submit button exists')
assert.equal(submit.props.disabled, false)

// A question with no options labels its free-text field as the answer itself.
const freeCard = {
  kind: 'detailed-question',
  key: 'free',
  sessionId: 'session-1',
  questions: [{ id: 'only', question: 'No options here' }],
}
const freeTree = renderTree(registered.entry.component({ matched: freeCard, t }))
assert.equal(byClass(freeTree, 'da-question').length, 1)
assert.equal(byClass(freeTree, 'da-options').length, 0)
assert.equal(textOf(freeTree, 'da-label'), '你的回答')
assert.equal(byClass(freeTree, 'da-pager').length, 0, 'a single question needs no dots')

// A marked first choice preselected both questions: answered dots, no hint.
const recommendedCard = {
  kind: 'detailed-question',
  key: 'recommended',
  sessionId: 'session-1',
  questions: [
    { id: 'r1', question: 'R1', options: [{ label: 'Yes (Recommended)' }, { label: 'No' }] },
    { id: 'r2', question: 'R2', options: [{ label: 'A (Recommended)' }, { label: 'B' }] },
  ],
}
const recommendedTree = renderTree(registered.entry.component({ matched: recommendedCard, t }))
assert.deepEqual(
  byClass(recommendedTree, 'da-dot').map(element => element.props['data-state']),
  ['answered', 'answered'],
)
assert.equal(textOf(recommendedTree, 'da-status'), '')

console.log('client smoke test passed')
