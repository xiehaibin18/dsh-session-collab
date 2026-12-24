import { createRequire } from 'node:module'
import { join } from 'node:path'

// Load the same built SDK as the Bun Web Host, not a second copy of Cordis.
const sdk = createRequire(join(process.env.DSH_HOME, 'profiles', 'package.json'))
export const { defineTool } = sdk('@deepseek-ai/dsh-tools')
export const { createUserMessage } = sdk('@deepseek-ai/dsh-llm')
export const { fallbackSessionTitle, normalizeSessionTitle } = sdk('@deepseek-ai/dsh-session-title')
const { HarnessError, errorMessage } = sdk('@deepseek-ai/dsh-error')
export { errorMessage }
const schemaModule = sdk('@deepseek-ai/schemastery')
export const schema = schemaModule.default ?? schemaModule

export class CollaborationError extends HarnessError {}

export function check(ok, code, message) {
  if (!ok) throw new CollaborationError(message, code)
}

export function integer(value, min, max) {
  check(Number.isSafeInteger(value) && value >= min && value <= max, 'INVALID_ARGS',
    `Expected an integer between ${min} and ${max}.`)
  return value
}

export function text(value, max) {
  check(value.trim() && value.length <= max, 'INVALID_ARGS', `Expected nonblank text up to ${max} characters.`)
  return value
}
