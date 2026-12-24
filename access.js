import { check } from './sdk.js'

export function access(ctx, agent, signal) {
  const visible = id => ctx.remoteAccess.allows({ kind: 'session', id })

  function current() {
    signal.throwIfAborted()
    check(agent && agent === ctx.agents.get(agent.id) && visible(agent.id),
      'CALLER_UNAVAILABLE', 'A live calling session is required.')
  }

  function verify(id) {
    current()
    check(visible(id), 'TARGET_UNAVAILABLE', 'The host does not allow access to this session.')
  }

  function deliverable(id) {
    verify(id)
    check(!ctx.workspaceRegistry.archivedSessionIds.includes(id), 'SESSION_ARCHIVED',
      'Restore the target session before sending a message.')
  }

  current()
  const workspace = ctx.workspaceRegistry.list().find(entry => entry.sessionIds.includes(agent.id))?.id ?? null
  return { id: agent.id, agent, workspace, signal, visible, verify, deliverable, current }
}
