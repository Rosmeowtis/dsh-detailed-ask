/**
 * dsh-detailed-ask — Web client half.
 *
 * One composer takeover answers every `user-questions/request`: the same
 * question card the shipped UI shows, plus a per-question confidence slider
 * (default 100%) and an optional note box. The answer batch it resolves keeps
 * the shipped vocabulary — `{ id, selected, custom }` — and adds
 * `confidence` / `note`, which this bundle's host tool exposes to the model.
 *
 * The entry rides the framework's temporary composer chain: it selects the
 * pending interaction this module publishes, so the resident composer returns
 * as soon as the request settles.
 */
window.__ModuleLoader__.load({
  id: 'dsh-detailed-ask',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /* ------------------------------------------------------------------ copy */

    const NS = 'detailedAsk'

    /** Simplified Chinese copy; the key set every other dictionary follows. */
    const zh = {
      title: '需要你的确认',
      counter: '第 {index} / {total} 题',
      prev: '上一题',
      next: '下一题',
      goto: '跳到第 {index} 题',
      confidence: '把握程度',
      confidenceHint: '0% 表示完全没把握，100% 表示非常确定',
      note: '备注（可选）',
      notePlaceholder: '补充说明、前提条件、其他考虑…会一并交给 Agent',
      custom: '其他答案',
      customPlaceholder: '可选：直接输入你的答案',
      answer: '你的回答',
      answerPlaceholder: '输入你的回答（必填）',
      customOverrides: '已填写其他答案，提交时用它取代所选选项',
      skip: '跳过此题',
      unskip: '取消跳过',
      multi: '可多选',
      recommended: '推荐',
      incomplete: '还有 {count} 题未作答，可以作答或逐题跳过',
      ready: '',
      submitting: '提交中…',
      cancel: '取消',
      submit: '提交回答',
      unavailable: '这道题已经不能再回答了',
      failed: '提交失败：{message}',
    }

    /** English copy. */
    const en = {
      title: 'Your input is needed',
      counter: 'Question {index} of {total}',
      prev: 'Previous question',
      next: 'Next question',
      goto: 'Go to question {index}',
      confidence: 'Confidence',
      confidenceHint: '0% means no confidence at all; 100% means you are sure',
      note: 'Note (optional)',
      notePlaceholder: 'Caveats, assumptions, anything else the agent should weigh…',
      custom: 'Other answer',
      customPlaceholder: 'Optional: type your own answer',
      answer: 'Your answer',
      answerPlaceholder: 'Type your answer (required)',
      customOverrides: 'Your own answer replaces the selected option when submitted',
      skip: 'Skip this question',
      unskip: 'Undo skip',
      multi: 'Select all that apply',
      recommended: 'Recommended',
      incomplete: '{count} question(s) still need an answer or a skip',
      ready: '',
      submitting: 'Submitting…',
      cancel: 'Cancel',
      submit: 'Submit answer',
      unavailable: 'This question can no longer be answered',
      failed: 'Submit failed: {message}',
    }

    /* --------------------------------------------------------------- helpers */

    /** Conventional recommendation suffix, split off the displayed label only. */
    const RECOMMENDED = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i

    /**
     * Split the recommendation suffix from an option label.
     * @param {string} label - original label, kept verbatim as the answer value.
     * @returns {{ label: string, recommended: boolean }} display label and state.
     */
    function parseRecommended(label) {
      return RECOMMENDED.test(label)
        ? { label: label.replace(RECOMMENDED, ''), recommended: true }
        : { label, recommended: false }
    }

    /**
     * Options preselected for an unanswered question: the marked choice of a
     * single-select question, or every marked choice of a multi-select one.
     * @param {object} question - question item.
     * @returns {string[]} labels to start selected.
     */
    function recommendedOptions(question) {
      const labels = (question.options ?? []).map(option => option.label)
      const candidates = question.multiSelect === true ? labels : labels.slice(0, 1)
      return candidates.filter(label => parseRecommended(label).recommended)
    }

    /**
     * Initial draft for one question.
     * @param {object} question - question item.
     * @returns {{ selected: string[], custom: string, confidence: number, note: string }} draft.
     */
    function createDraft(question) {
      return { selected: recommendedOptions(question), custom: '', confidence: 100, note: '' }
    }

    /**
     * Whether a draft carries an answer at all.
     * @param {{ selected: string[], custom: string }} draft - one question draft.
     * @returns {boolean} true when the user picked an option or typed an answer.
     */
    function isAnswered(draft) {
      return (draft?.selected?.length ?? 0) > 0 || (draft?.custom ?? '').trim() !== ''
    }

    /** Bump for a reload-unique card key prefix. */
    let nextCardId = 0

    /** Resolvers captured without relying on `Promise.withResolvers`. */
    function deferred() {
      let resolve = () => {}
      let reject = () => {}
      const promise = new Promise((accept, refuse) => { resolve = accept; reject = refuse })
      return { promise, resolve, reject }
    }

    /**
     * Build the wire-shaped rejection the host restores from `name` and `code`.
     * @param {'ASK_ABORTED' | 'ASK_CANCELLED'} code - rejection code.
     * @param {string} message - human-readable message.
     * @returns {Error} rejection carrying `name` and `code`.
     */
    function questionError(code, message) {
      const error = new Error(message)
      error.name = 'UserQuestionError'
      error.code = code
      return error
    }

    /**
     * Read a failure message without assuming an Error.
     * @param {unknown} error - thrown value.
     * @returns {string} message text.
     */
    function messageOf(error) {
      return error instanceof Error ? error.message : String(error)
    }

    /* ------------------------------------------------------------------ card */

    /** One pending request this client is answering. */
    class DetailedQuestion {
      #deferred
      #delegated
      #settled = false

      /**
       * @param {object} sessionId - Session whose composer shows the card.
       * @param {object[]} questions - the request's question batch.
       */
      constructor(sessionId, questions) {
        this.kind = 'detailed-question'
        this.sessionId = sessionId
        this.questions = questions
        this.key = `detailed-question:${String(sessionId)}:${String(nextCardId += 1)}`
        this.answerable = true
        this.#delegated = Symbol('detailed-ask delegation')
        this.#deferred = deferred()
        this.result = this.#deferred.promise
      }

      /**
       * Resolve the host wait with one complete answer batch.
       * @param {object[]} answers - one item per question.
       * @returns {boolean} whether this card still accepted the answer.
       */
      submit(answers) {
        if (this.#settled || !this.answerable) return false
        this.#settled = true
        this.answerable = false
        this.#deferred.resolve({ answers })
        return true
      }

      /** End the wait as a user cancellation. */
      cancel() {
        this.#fail(questionError('ASK_CANCELLED', 'the user cancelled ask_user_question'))
      }

      /** End the wait because its lifetime ended. */
      abort() {
        this.#fail(questionError('ASK_ABORTED', 'ask_user_question was aborted before the user answered'))
      }

      /** Hand the request to the next answerer on plugin teardown. */
      delegate() {
        this.#fail(this.#delegated)
      }

      /**
       * @param {unknown} reason - rejection reason.
       * @returns {boolean} whether the rejection asks the listener to delegate.
       */
      isDelegation(reason) {
        return reason === this.#delegated
      }

      #fail(reason) {
        if (this.#settled) return
        this.#settled = true
        this.answerable = false
        this.#deferred.reject(reason)
      }
    }

    /** Drafts survive a composer remount (Session navigation) for their own card. */
    const draftCache = new Map()

    /**
     * Start from the cached drafts of this card, or fresh ones.
     * @param {string} key - card key.
     * @param {object[]} questions - the request's question batch.
     * @returns {{ drafts: object[], skips: boolean[], index: number }} editable state.
     */
    function readCached(key, questions) {
      const cached = draftCache.get(key)
      if (cached !== undefined
        && cached.drafts.length === questions.length
        && cached.skips.length === questions.length
        && Number.isInteger(cached.index)
        && cached.index >= 0
        && cached.index < questions.length) {
        return cached
      }
      return { drafts: questions.map(createDraft), skips: questions.map(() => false), index: 0 }
    }

    /**
     * The first question that is neither answered nor skipped.
     * @param {object[]} questions - the request's question batch.
     * @param {object[]} drafts - one draft per question.
     * @param {boolean[]} skips - per-question skip state.
     * @returns {number} question index, or -1 when every question is settled.
     */
    function firstIncomplete(questions, drafts, skips) {
      return questions.findIndex((_question, position) => skips[position] !== true && !isAnswered(drafts[position]))
    }

    /**
     * Build the submitted batch, keeping the shipped answer vocabulary.
     * @param {object[]} questions - the request's question batch.
     * @param {object[]} drafts - one draft per question.
     * @param {boolean[]} skips - per-question skip state.
     * @returns {object[]} answer items.
     */
    function buildAnswers(questions, drafts, skips) {
      return questions.map((question, index) => {
        if (skips[index] === true) return { id: question.id, selected: [] }
        const draft = drafts[index]
        const custom = draft.custom.trim()
        const selected = custom !== '' && question.multiSelect !== true ? [] : [...draft.selected]
        return {
          id: question.id,
          selected,
          ...custom !== '' ? { custom } : {},
          confidence: draft.confidence,
          ...draft.note.trim() !== '' ? { note: draft.note.trim() } : {},
        }
      })
    }

    /**
     * Present one forwarded request until its card settles.
     * @param {object} ctx - client plugin context.
     * @param {object} owner - scoped context the request was routed for.
     * @param {object} request - forwarded question request.
     * @param {Function} next - delegates to the next answerer.
     * @param {Function} publish - this plugin's pending-interaction publisher.
     * @returns {Promise<object>} the answer batch, or a rejection.
     */
    async function answerQuestion(ctx, owner, request, next, publish) {
      const sessionId = ctx.sessions.scopeOf(owner)
      if (sessionId === undefined) return next()
      const pending = new DetailedQuestion(sessionId, request.questions)
      const completed = deferred()
      const remove = publish(pending, async () => {
        pending.delegate()
        await completed.promise
      })
      const onAbort = () => { pending.abort() }
      request.signal?.addEventListener('abort', onAbort, { once: true })
      if (request.signal?.aborted === true) onAbort()
      try {
        try {
          return await pending.result
        } catch (error) {
          if (pending.isDelegation(error)) return await next()
          throw error
        }
      } finally {
        request.signal?.removeEventListener('abort', onAbort)
        remove()
        completed.resolve()
        draftCache.delete(pending.key)
      }
    }

    /* ------------------------------------------------------------- composer */

    /** Composer takeover router: one card, mounted by its own key. */
    function QuestionCard(props) {
      return h(QuestionFlow, { key: props.matched.key, card: props.matched, t: props.t })
    }

    /**
     * The detailed question card.
     * @param {object} props - matched card carrier and the locale translator.
     * @returns {object} React element.
     */
    function QuestionFlow({ card, t }) {
      const questions = card.questions
      const total = questions.length
      const initial = readCached(card.key, questions)
      const [drafts, setDrafts] = React.useState(initial.drafts)
      const [skips, setSkips] = React.useState(initial.skips)
      const [position, setPosition] = React.useState(initial.index)
      const [phase, setPhase] = React.useState('editing')
      const [failure, setFailure] = React.useState('')
      const bodyRef = React.useRef(null)

      React.useEffect(() => {
        draftCache.set(card.key, { drafts, skips, index: position })
      }, [card.key, drafts, skips, position])

      // Navigation starts a question from its first line, like the pager does.
      React.useEffect(() => {
        bodyRef.current?.scrollTo?.({ top: 0 })
      }, [position])

      const index = Math.min(Math.max(position, 0), total - 1)
      const question = questions[index]
      const unanswered = firstIncomplete(questions, drafts, skips) === -1
        ? 0
        : questions.reduce((count, _item, spot) => (
          skips[spot] === true || isAnswered(drafts[spot]) ? count : count + 1
        ), 0)

      const goTo = (next) => {
        setPosition(Math.min(Math.max(next, 0), total - 1))
      }

      const updateDraft = (target, updater) => {
        setDrafts(previous => previous.map((draft, spot) => (spot === target ? updater(draft) : draft)))
      }

      const chooseOption = (target, item, label) => {
        updateDraft(target, (draft) => {
          if (item.multiSelect === true) {
            const selected = draft.selected.includes(label)
              ? draft.selected.filter(entry => entry !== label)
              : [...draft.selected, label]
            return { ...draft, selected }
          }
          return { ...draft, selected: draft.selected[0] === label ? [] : [label], custom: '' }
        })
      }

      const toggleSkip = (target) => {
        setSkips(previous => previous.map((skip, spot) => (spot === target ? !skip : skip)))
      }

      const submit = () => {
        if (phase !== 'editing') return
        // An incomplete batch sends the user to the first question still open.
        const missing = firstIncomplete(questions, drafts, skips)
        if (missing !== -1) {
          goTo(missing)
          return
        }
        try {
          if (card.submit(buildAnswers(questions, drafts, skips)) !== true) throw new Error(t('unavailable'))
          setPhase('submitting')
        } catch (error) {
          setFailure(messageOf(error))
          setPhase('failed')
        }
      }

      const cancel = () => {
        if (phase === 'submitting') return
        try {
          card.cancel()
        } catch (error) {
          setFailure(messageOf(error))
          setPhase('failed')
        }
      }

      const tone = phase === 'failed' ? 'error' : unanswered > 0 ? 'warn' : 'none'
      const status = phase === 'failed'
        ? t('failed', { message: failure })
        : phase === 'submitting'
          ? t('submitting')
          : unanswered > 0
            ? t('incomplete', { count: unanswered })
            : t('ready')

      return h('div', { className: 'da-root' },
        h('style', null, CSS),
        h('div', { className: 'da-card' },
          h('div', { className: 'da-strip' },
            h('span', { className: 'da-strip-title' }, t('title')),
            h('div', { className: 'da-nav' },
              h('button', {
                type: 'button',
                className: 'da-arrow',
                disabled: index === 0,
                'aria-label': t('prev'),
                onClick: () => goTo(index - 1),
              }, '\u2039'),
              h('span', { className: 'da-counter' }, t('counter', { index: index + 1, total })),
              h('button', {
                type: 'button',
                className: 'da-arrow',
                disabled: index === total - 1,
                'aria-label': t('next'),
                onClick: () => goTo(index + 1),
              }, '\u203a'),
            ),
          ),
          h('div', { className: 'da-body', ref: bodyRef },
            renderQuestion({
              t,
              question,
              index,
              draft: drafts[index],
              skipped: skips[index] === true,
              onChoose: label => chooseOption(index, question, label),
              onCustom: value => updateDraft(index, draft => ({ ...draft, custom: value })),
              onConfidence: value => updateDraft(index, draft => ({ ...draft, confidence: value })),
              onNote: value => updateDraft(index, draft => ({ ...draft, note: value })),
              onToggleSkip: () => toggleSkip(index),
            }),
          ),
          total < 2 ? null : h('div', { className: 'da-pager' }, questions.map((item, spot) => {
            const state = skips[spot] === true ? 'skipped' : isAnswered(drafts[spot]) ? 'answered' : 'unanswered'
            return h('button', {
              key: `${item.id}-dot-${String(spot)}`,
              type: 'button',
              className: 'da-dot',
              'data-state': state,
              'data-current': spot === index ? 'true' : 'false',
              'aria-label': t('goto', { index: spot + 1 }),
              'aria-current': spot === index ? 'step' : 'false',
              onClick: () => setPosition(spot),
            })
          })),
          h('div', { className: 'da-actions' },
            h('span', { className: 'da-status', 'data-tone': tone }, status),
            h('button', {
              type: 'button',
              className: 'da-button',
              'data-variant': 'ghost',
              disabled: phase === 'submitting',
              onClick: cancel,
            }, t('cancel')),
            h('button', {
              type: 'button',
              className: 'da-button',
              'data-variant': 'primary',
              disabled: phase !== 'editing',
              onClick: submit,
            }, t('submit')),
          ),
        ),
      )
    }

    /**
     * Render one question of the card.
     * @param {object} args - question, draft, and handlers.
     * @returns {object} React element.
     */
    function renderQuestion(args) {
      const { t, question, index, draft, skipped, onChoose, onCustom, onConfidence, onNote, onToggleSkip } = args
      const options = question.options ?? []
      const optionless = options.length === 0
      const customActive = !optionless && question.multiSelect !== true && draft.custom.trim() !== ''
      return h('section', {
        key: `${question.id}-${String(index)}`,
        className: 'da-question',
        'data-skipped': skipped ? 'true' : 'false',
      },
      h('div', { className: 'da-head' },
        question.header === undefined ? null : h('span', { className: 'da-header' }, question.header),
        question.multiSelect === true ? h('span', { className: 'da-header' }, t('multi')) : null,
        h('button', { type: 'button', className: 'da-skip', onClick: onToggleSkip }, skipped ? t('unskip') : t('skip')),
      ),
      h('div', { className: 'da-prompt' }, question.question),
      question.detail === undefined ? null : h('pre', { className: 'da-detail' }, question.detail),
      options.length === 0 ? null : h('div', { className: 'da-options' }, options.map((option) => {
        const parsed = parseRecommended(option.label)
        return h('button', {
          key: option.label,
          type: 'button',
          className: 'da-option',
          'aria-pressed': draft.selected.includes(option.label) ? 'true' : 'false',
          'data-dimmed': customActive ? 'true' : 'false',
          disabled: skipped,
          onClick: () => onChoose(option.label),
        },
        h('span', { className: 'da-option-label' },
          parsed.label,
          parsed.recommended ? h('span', { className: 'da-recommended' }, t('recommended')) : null),
        option.description === undefined ? null : h('span', { className: 'da-option-desc' }, option.description))
      })),
      h('label', { className: 'da-field' },
        h('span', { className: 'da-label' }, t(optionless ? 'answer' : 'custom')),
        h('textarea', {
          className: 'da-textarea',
          rows: 1,
          value: draft.custom,
          disabled: skipped,
          placeholder: t(optionless ? 'answerPlaceholder' : 'customPlaceholder'),
          onChange: event => onCustom(event.target.value),
        })),
      customActive ? h('div', { className: 'da-hint' }, t('customOverrides')) : null,
      h('div', { className: 'da-field' },
        h('span', { className: 'da-label' }, t('confidence')),
        h('div', { className: 'da-confidence' },
          h('input', {
            className: 'da-range',
            type: 'range',
            min: 0,
            max: 100,
            step: 5,
            value: draft.confidence,
            disabled: skipped,
            'aria-label': t('confidence'),
            onChange: event => onConfidence(Number(event.target.value)),
          }),
          h('span', { className: 'da-confidence-value' }, `${String(draft.confidence)}%`)),
        h('span', { className: 'da-hint' }, t('confidenceHint'))),
      h('label', { className: 'da-field' },
        h('span', { className: 'da-label' }, t('note')),
        h('textarea', {
          className: 'da-textarea',
          rows: 1,
          value: draft.note,
          disabled: skipped,
          placeholder: t('notePlaceholder'),
          onChange: event => onNote(event.target.value),
        })))
    }

    /* ----------------------------------------------------------------- style */

    const CSS = `
.da-root{box-sizing:border-box;display:flex;flex-direction:column;align-items:center;padding:8px calc(var(--dsh-composer-side-clearance,20px) + 12px) 12px;container-type:inline-size}
.da-card{box-sizing:border-box;display:flex;flex-direction:column;width:100%;max-width:var(--dsh-chat-content-width,780px);overflow:hidden;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-xl,16px);background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-1));box-shadow:var(--dsw-shadow-lv2,0 8px 24px rgba(0,0,0,.12));color:var(--dsw-alias-label-primary)}
.da-strip{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 16px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:13px;line-height:18px}
.da-strip-title{color:var(--dsw-alias-label-primary);font-weight:500}
.da-body{display:flex;flex-direction:column;overflow-y:auto;max-height:var(--dsh-composer-text-max-height,52vh);padding:2px 16px 0}
.da-question{display:flex;flex-direction:column;gap:10px;padding:14px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}
.da-question:last-child{border-bottom:0}
.da-question[data-skipped='true'] .da-options,.da-question[data-skipped='true'] .da-prompt,.da-question[data-skipped='true'] .da-detail{opacity:.5}
.da-head{display:flex;align-items:baseline;flex-wrap:wrap;gap:8px}
.da-header{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:16px;letter-spacing:.04em;text-transform:uppercase}
.da-head .da-skip{margin-left:auto}
.da-skip{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:16px;padding:0;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.da-skip:hover{color:var(--dsw-alias-label-primary)}
.da-prompt{font-size:15px;line-height:22px;font-weight:500;white-space:pre-wrap;word-break:break-word}
.da-detail{margin:0;max-height:220px;overflow:auto;padding:8px 10px;border-radius:10px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:13px;line-height:20px;white-space:pre-wrap;word-break:break-word}
.da-options{display:flex;flex-wrap:wrap;gap:8px}
.da-option{display:flex;flex-direction:column;align-items:flex-start;gap:2px;max-width:100%;padding:8px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;text-align:left;cursor:pointer}
.da-option:hover:not(:disabled){border-color:var(--dsw-alias-border-l2)}
.da-option[aria-pressed='true']{border-color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent)}
.da-option[data-dimmed='true']{opacity:.5}
.da-option:disabled,.da-skip:disabled{opacity:.5;cursor:default}
.da-option-label{font-size:14px;line-height:20px;word-break:break-word}
.da-option-desc{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:17px;word-break:break-word}
.da-recommended{margin-left:6px;color:var(--dsw-alias-brand-primary);font-size:11px;line-height:16px}
.da-field{display:flex;flex-direction:column;gap:4px}
.da-label{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:16px}
.da-hint{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}
.da-textarea{box-sizing:border-box;width:100%;min-height:34px;max-height:160px;resize:vertical;padding:7px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:19px}
.da-textarea:focus-visible,.da-range:focus-visible,.da-option:focus-visible,.da-button:focus-visible,.da-skip:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.da-confidence{display:flex;align-items:center;gap:10px}
.da-range{flex:1 1 auto;min-width:110px;accent-color:var(--dsw-alias-brand-primary);cursor:pointer}
.da-range:disabled{cursor:default}
.da-confidence-value{min-width:44px;text-align:right;font-size:13px;font-variant-numeric:tabular-nums}
.da-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid var(--dsw-alias-border-l1)}
.da-status{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:16px}
.da-status[data-tone='warn']{color:var(--dsw-alias-state-warn-primary)}
.da-status[data-tone='error']{color:var(--dsw-alias-state-error-primary)}
.da-button{appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:transparent;color:inherit;font:inherit;font-size:13px;line-height:18px;padding:6px 16px;cursor:pointer}
.da-button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.da-button:disabled{opacity:.5;cursor:default}
.da-button[data-variant='primary']{border-color:transparent;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}
.da-button[data-variant='ghost']{border-color:transparent;color:var(--dsw-alias-label-secondary)}
.da-nav{display:flex;align-items:center;gap:6px}
.da-arrow{appearance:none;display:flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:transparent;color:inherit;font-size:16px;line-height:1;cursor:pointer}
.da-arrow:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1)}
.da-arrow:disabled{opacity:.35;cursor:default}
.da-counter{min-width:84px;text-align:center;font-variant-numeric:tabular-nums}
.da-pager{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:8px;padding:4px 16px 10px}
.da-dot{appearance:none;width:10px;height:10px;padding:0;border:1px solid var(--dsw-alias-border-l2);border-radius:50%;background:transparent;cursor:pointer}
.da-dot[data-state='answered']{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-brand-primary)}
.da-dot[data-state='skipped']{border-color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-label-secondary);opacity:.55}
.da-dot[data-current='true']{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.da-arrow:focus-visible,.da-dot:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
`

    /* ---------------------------------------------------------------- plugin */

    /**
     * Client plugin body: dictionaries, the pending-interaction domain, the
     * forwarded-request answerer, and the composer takeover.
     * @param {object} ctx - client plugin context.
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'detailed-ask: dictionaries')
      const publish = ctx.uiSession.registerPendingInteraction(() => 0)
      ctx.effect(() => ctx.remote.$on('user-questions/request', function (request, next) {
        return answerQuestion(ctx, this, request, next, publish)
      }), 'detailed-ask: user-question answerer')
      ctx.slots.inject('conversation.composer', () => ctx.slots.register({
        name: 'conversation.composer',
        priority: 0,
        locale: NS,
        select: owner => owner.pendingInteraction?.kind === 'detailed-question'
          ? owner.pendingInteraction
          : null,
      }, QuestionCard))
    }

    return {
      inject: ['slots', 'sessions', 'remote', 'uiSession', 'locale'],
      apply,
    }
  },
})
