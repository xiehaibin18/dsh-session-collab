import { HarnessError, errorMessage } from '@deepseek-ai/dsh-error'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { fallbackSessionTitle, normalizeSessionTitle } from '@deepseek-ai/dsh-session-title'
import { defineTool } from '@deepseek-ai/dsh-tools'
import * as schemaModule from '@deepseek-ai/schemastery'

// Static imports keep the plugin on the host's own SDK build: the Bun Web Host deduplicates them
// in a thin Profile, and the AOT binary resolves them to the compiled-in modules instead of a disk copy.
export { createUserMessage, defineTool, errorMessage, fallbackSessionTitle, normalizeSessionTitle }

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
