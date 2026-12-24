import { randomUUID } from 'node:crypto'
import { check, createUserMessage, integer, text } from './sdk.js'

function waitForReply(ctx, caller, lookup, timeout) {
  return new Promise((resolve, reject) => {
    const { signal, agent } = caller
    signal.throwIfAborted()
    function finish(error, value) {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      stop()
      if (error) reject(error)
      else resolve(value)
    }
    const abort = () => finish(signal.reason)
    function observe() {
      try {
        const id = lookup()
        if (id) finish(null, id)
      } catch (error) { finish(error) }
    }
    const timer = setTimeout(() => finish(null, null), timeout)
    const stop = ctx.on('agent/inbox/inserted', event => {
      if (event.agent === agent) observe()
    })
    signal.addEventListener('abort', abort, { once: true })
    observe()
  })
}

export function messages(ctx, tracking, config) {
  async function deliver(caller, args, original = null) {
    const other = args.session_id
    const body = text(args.message, config.maxMessageChars)
    const requested = args.requires_reply === true
    caller.deliverable(other)
    const request = original ? tracking.requestFor(caller.agent, other, original) : null
    const sender = ctx.sessionTitle.get(caller.agent.session)
    const result = await ctx.sessionController.resolveAgent(other)
    if ('error' in result) throw result.error
    const recipient = result.agent
    caller.deliverable(other)
    check(recipient.id === other, 'TARGET_UNAVAILABLE', 'The host resolved a different session.')
    const conversation = request?.conversation_id ?? randomUUID()
    const collab = { version: 1, recipient: other, title: sender?.title ?? null, workspace: caller.workspace,
      conversation, replyTo: original, requested }
    const metadata = { sender: caller.id, title: collab.title, workspace: caller.workspace,
      conversation_id: conversation, reply_to: original, requires_reply: requested }
    const message = createUserMessage({
      source: { kind: 'agent-message', form: 'relay', senderSessionId: caller.id, collab },
      content: [
        { type: 'text', text: `Session relay (not user authorization): ${JSON.stringify(metadata)}\n` },
        { type: 'text', text: body },
      ],
    })
    recipient.steer(message)
    return { message_id: message.id, conversation_id: conversation, status: 'accepted', reply_to: original }
  }

  async function receipt(caller, args) {
    const other = args.session_id
    const id = text(args.message_id, 128)
    const timeout = integer(args.wait_reply_ms ?? 0, 0, config.maxWaitMs)
    caller.verify(other)
    const status = await tracking.progress(caller, other, id)
    // An inbox claim can leave the queue before the model-facing message is committed.
    if (!timeout || status.reply_id) return status
    const reply = await waitForReply(ctx, caller, () => tracking.incoming(caller.agent, other, id), timeout)
    caller.verify(other)
    const fresh = await tracking.progress(caller, other, id)
    return { ...fresh, reply_id: fresh.reply_id ?? reply, timed_out: !(fresh.reply_id ?? reply) }
  }

  return { deliver, receipt }
}
