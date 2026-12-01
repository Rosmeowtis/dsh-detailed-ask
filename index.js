/**
 * dsh-detailed-ask — host half.
 *
 * Replaces the model-facing `ask_user_question` tool with the same question
 * schema, but its result also carries, per answered question, the `confidence`
 * (0–100) and the optional `note` the Web card collects from the user.
 *
 * Placement: rendering a question is a host UI capability, while the tool
 * belongs to the presets that include it. A plugin-layer registration cannot
 * shadow a preset tool, so — like the shipped hashline tools — this registers
 * on each agent's own (nearer) scope layer from `agent/created`, plus once for
 * every live agent when the plugin loads, so enabling or reloading the bundle
 * reaches a conversation that was already running. The agent's layer wins over
 * the preset's, and it unwinds when the agent is disposed.
 *
 * The definition is written against the registry's raw JSON Schema vocabulary
 * instead of `defineTool`, so this bundle imports nothing and loads from any
 * directory: a linked local package resolves no bare package specifiers.
 *
 * @module dsh-detailed-ask
 */

/** Cordis row id. */
export const name = 'detailed-ask'

/** The tool registry and the human-answer seam this tool consumes. */
export const inject = ['tools', 'userQuestions']

/** Model-facing meaning of a skipped answer item, shared wording with the shipped tool. */
const skippedAnswerGuidance = 'An answer item with empty selected and no custom means the user skipped that question: '
  + 'continue without it, do not ask it again, and do not treat the skip as permission.'

const description = 'Ask the user a concise question when you need confirmation, a choice, or missing information before proceeding. '
  + skippedAnswerGuidance + ' '
  + 'Every answered item also carries confidence and, when the user typed one, note. '
  + 'confidence is an integer from 0 to 100: how sure the user is about that answer (100 = fully sure, and the default). '
  + 'note is the user\'s own extra consideration — a caveat, an assumption, a preference that did not fit the options. '
  + 'Read both: when confidence is low, treat the answer as a tentative assumption — confirm it before relying on it, or keep a fallback ready; '
  + 'when a note is present, fold it into the decision instead of looking only at the selected label. '
  + 'An answered item without confidence was not answered by this client; assume the default.'

/** The question list shared with the shipped tool, so the model sees one vocabulary. */
const parameters = {
  type: 'object',
  additionalProperties: false,
  required: ['questions'],
  properties: {
    questions: {
      type: 'array',
      description: 'Questions to ask the user before continuing.',
      items: {
        type: 'object',
        additionalProperties: true,
        required: ['id', 'question'],
        properties: {
          id: { type: 'string', description: 'Stable id for this question; echoed in the answer.' },
          question: { type: 'string', description: 'The specific question to ask the user.' },
          header: {
            type: 'string',
            description: 'Optional short heading for the question, such as "Confirm" or "Choose Mode".',
          },
          options: {
            type: 'array',
            description: 'Optional choices to show the user. If you recommend one, put it first and append "(Recommended)" to that label.',
            items: {
              type: 'object',
              additionalProperties: true,
              required: ['label'],
              properties: {
                label: { type: 'string', description: 'Short user-facing option label.' },
                description: { type: 'string', description: 'One sentence explaining the tradeoff or impact.' },
              },
            },
          },
          multi_select: {
            type: 'boolean',
            description: 'Whether the user may select more than one option. Defaults to false.',
          },
        },
      },
    },
  },
}

/** Canonical result shape: the shipped answer batch plus per-item confidence and note. */
const answersSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['answers'],
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'selected'],
        properties: {
          id: { type: 'string' },
          selected: { type: 'array', items: { type: 'string' } },
          custom: { type: 'string' },
          confidence: { type: 'integer', description: 'How sure the user is about this answer, 0–100.' },
          note: { type: 'string', description: 'The user\'s own extra consideration for this answer.' },
        },
      },
    },
  },
}

/**
 * Reject a question list the seam cannot represent.
 * @param {unknown} value - parsed model arguments' `questions` value.
 * @returns {object[]} the validated question list.
 */
function assertQuestions(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('ask_user_question requires a non-empty questions array')
  }
  for (const [index, question] of value.entries()) {
    const where = `questions[${String(index)}]`
    if (typeof question !== 'object' || question === null || Array.isArray(question)) {
      throw new Error(`${where} must be an object`)
    }
    if (typeof question.id !== 'string' || question.id === '') throw new Error(`${where}.id must be a non-empty string`)
    if (typeof question.question !== 'string' || question.question === '') {
      throw new Error(`${where}.question must be a non-empty string`)
    }
    if (question.header !== undefined && typeof question.header !== 'string') {
      throw new Error(`${where}.header must be a string`)
    }
    if (question.multi_select !== undefined && typeof question.multi_select !== 'boolean') {
      throw new Error(`${where}.multi_select must be a boolean`)
    }
    if (question.options === undefined) continue
    if (!Array.isArray(question.options)) throw new Error(`${where}.options must be an array`)
    for (const [optionIndex, option] of question.options.entries()) {
      const spot = `${where}.options[${String(optionIndex)}]`
      if (typeof option !== 'object' || option === null || Array.isArray(option)) throw new Error(`${spot} must be an object`)
      if (typeof option.label !== 'string' || option.label === '') throw new Error(`${spot}.label must be a non-empty string`)
      if (option.description !== undefined && typeof option.description !== 'string') {
        throw new Error(`${spot}.description must be a string`)
      }
    }
  }
  return value
}

/**
 * Project one question argument onto the seam's question vocabulary.
 * @param {object} question - model-supplied question.
 * @returns {object} client-safe question item.
 */
function toQuestionItem(question) {
  return {
    id: question.id,
    question: question.question,
    ...question.header !== undefined ? { header: question.header } : {},
    ...question.options !== undefined ? { options: question.options } : {},
    ...question.multi_select !== undefined ? { multiSelect: question.multi_select } : {},
  }
}

/**
 * Project one seam answer item onto the tool's result vocabulary.
 * @param {object} answer - answer produced by an answering client.
 * @returns {object} result item the model reads.
 */
function toAnswerItem(answer) {
  const confidence = answer.confidence
  const note = answer.note
  return {
    id: answer.id,
    selected: [...answer.selected],
    ...answer.custom !== undefined ? { custom: answer.custom } : {},
    ...typeof confidence === 'number' && Number.isInteger(confidence) && confidence >= 0 && confidence <= 100
      ? { confidence }
      : {},
    ...typeof note === 'string' && note.trim() !== '' ? { note: note.trim() } : {},
  }
}

/**
 * Build the shadowing tool definition.
 * @param {object} ctx - plugin context; supplies the `userQuestions` seam.
 * @returns {object} registry-ready tool definition.
 */
function buildTool(ctx) {
  return {
    name: 'ask_user_question',
    description,
    parameters,
    output: {
      schema: answersSchema,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const questions = assertQuestions(args?.questions)
      const result = await ctx.userQuestions.ask({
        questions: questions.map(toQuestionItem),
        ...exec.agent !== undefined ? { agent: exec.agent } : {},
        signal: exec.signal,
      })
      return { answers: result.answers.map(toAnswerItem) }
    },
  }
}

/**
 * Install the per-agent shadowing tool.
 * @param {object} ctx - plugin root context.
 */
export function apply(ctx) {
  const registered = new WeakSet()
  const disposers = new Set()
  const install = (agent) => {
    if (registered.has(agent)) return
    registered.add(agent)
    try {
      disposers.add(agent.ctx.tools.register(buildTool(ctx)))
    } catch (error) {
      // One agent's layer failing must not take the whole plugin down; the
      // preset tool simply stays authoritative for that agent.
      ctx.logger?.warn(`detailed-ask: could not shadow ask_user_question for agent ${String(agent.id)}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  ctx.effect(() => {
    const off = ctx.on('agent/created', ({ agent }) => { install(agent) })
    // Shadow the preset tool for agents that already exist when this plugin
    // loads, so enabling or reloading the bundle reaches a live conversation on
    // its next step instead of waiting for the next resume or a new Session.
    for (const agent of ctx.get?.('agents')?.list?.() ?? []) install(agent)
    return () => {
      off()
      for (const dispose of disposers) dispose()
      disposers.clear()
    }
  }, 'detailed-ask: per-agent ask_user_question')
}
