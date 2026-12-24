import { z } from 'zod'
import { check } from './sdk.js'

const KEY = 'localSessionCollab'
const WINDOW = 128
const receipt = z.strictObject({
  id: z.string(), sender: z.string(), replyTo: z.string().nullable(),
  conversation_id: z.string(),
  requested: z.boolean(), turn: z.number().int().nullable(), status: z.string(),
})
const stateSchema = z.strictObject({
  session: z.string(), inherited: z.number().int(), turn: z.number().int().nullable(),
  received: z.array(receipt).max(WINDOW),
  accepted: z.array(z.strictObject({
    id: z.string(), sender: z.string(), replyTo: z.string(), conversation_id: z.string(),
  })).max(WINDOW),
})

function isRelay(message, receiver) {
  const { source } = message
  if (source?.kind !== 'agent-message' || source.form !== 'relay') return false
  const info = source.collab
  return info?.recipient === receiver && info.version === 1 && typeof source.senderSessionId === 'string'
    && typeof info.conversation === 'string'
    && typeof info.requested === 'boolean' && (info.replyTo === null || typeof info.replyTo === 'string')
}

// Keep only routing and progress. Message bodies stay in their original session events.
export const projection = {
  key: KEY, stateVersion: 4, stateSchema,
  init: (header, inherited) => ({ session: header.id, inherited, turn: null, received: [], accepted: [] }),
  apply(state, event) {
    if (event.seq < state.inherited) return state
    const { type, data } = event
    if (type === 'agent/inbox/spliced') {
      // Track replies from acceptance, before they become model input.
      let accepted = state.accepted
      for (const msg of data.inserted) {
        if (!isRelay(msg, state.session) || !msg.source.collab.replyTo) continue
        const { senderSessionId, collab } = msg.source
        const reply = { id: msg.id, sender: senderSessionId, replyTo: collab.replyTo, conversation_id: collab.conversation }
        accepted = [...accepted.slice(1 - WINDOW), reply]
      }
      return accepted === state.accepted ? state : { ...state, accepted }
    }
    if (type === 'turn/start') return { ...state, turn: data.turn }
    if (type === 'turn/end') {
      const received = state.received.map(row => row.turn === data.turn && row.status === 'processing'
        ? { ...row, status: data.reason.kind } : row)
      return { ...state, turn: null, received }
    }
    if (type !== 'user/message' || !isRelay(data, state.session)) return state
    const { senderSessionId, collab } = data.source
    const row = { id: data.id, sender: senderSessionId, replyTo: collab.replyTo,
      conversation_id: collab.conversation,
      requested: collab.requested, turn: state.turn, status: 'processing' }
    const received = state.received.filter(entry => entry.id !== row.id).slice(1 - WINDOW)
    return { ...state, received: [...received, row] }
  },
}

export function tracking(ctx, handle) {
  const state = agent => handle.stateOf(agent.session)
  const incoming = (agent, sender, original) => {
    const replies = state(agent).accepted
    return replies.findLast(row => row.sender === sender && row.replyTo === original)?.id
  }

  function requestFor(agent, other, original) {
    const { received, accepted } = state(agent)
    const matches = row => row.id === original && row.sender === other
    const request = received.find(matches) ?? accepted.find(matches)
    check(request, 'INVALID_REPLY', 'Match the sender and message ID in session_inbox.')
    return request
  }

  async function progress(caller, other, id) {
    const lease = await ctx.sessionQuery.observeSession(other, { signal: caller.signal })
    try {
      caller.verify(other)
      const entry = ctx.sessionData.getState(lease.data, KEY)
      if (entry?.error) throw entry.error
      const row = entry?.value.received.find(item => item.id === id && item.sender === caller.id)
      const inbox = ctx.sessionData.getState(lease.data, 'inbox')
      if (inbox?.error) throw inbox.error
      const belongs = msg => msg.id === id && msg.source?.senderSessionId === caller.id
      const queued = inbox?.value.queues['next-step'].some(belongs)
      const claimed = inbox?.value.claim.pending.some(belongs)
      const reply = incoming(caller.agent, other, id)
      let status = row?.status ?? 'unknown'
      if (queued) status = 'queued'
      if (claimed) status = 'claimed'
      return { message_id: id, status, reply_id: reply ?? null }
    } finally { lease[Symbol.dispose]() }
  }

  return { incoming, requestFor, progress }
}
