import { check, CollaborationError, errorMessage, fallbackSessionTitle, integer, normalizeSessionTitle, text } from './sdk.js'

function publicState(state) {
  return { active: state.active, running: state.running, cursor: state.cursor,
    pending: state.pendingInput, queued: state.queue?.length ?? null }
}

function visibleMessage({ event }, budget) {
  const user = event.type === 'user/message'
  if (!user && event.type !== 'assistant/message') return []
  const message = user ? event.data : event.data.message
  const kind = message.source.kind
  if (user && kind !== 'user' && kind !== 'agent-message') return []
  const content = message.content.filter(block => block.type === 'text').map(block => block.text).join('')
  if (!content) return []
  return [{ seq: event.seq, role: message.role, source: kind, text: content.slice(0, budget),
    truncated: content.length > budget, sender_session_id: message.source.senderSessionId ?? null }]
}

export function sessions(ctx, config, deliver) {
  const control = ctx.sessionController
  const registry = ctx.workspaceRegistry
  const archived = id => registry.archivedSessionIds.includes(id)
  const pinned = id => registry.pinnedSessionIds.includes(id)

  function workspaces(caller) {
    return registry.list().filter(entry => ctx.remoteAccess.allows({ kind: 'workspace', id: entry.id }))
      .map(entry => ({ workspace_id: entry.id, title: entry.title, current: entry.id === caller.workspace }))
  }

  function sessionScope(workspaceId) {
    const owners = new Map()
    let workspace
    for (const entry of registry.list()) {
      if (!ctx.remoteAccess.allows({ kind: 'workspace', id: entry.id })) continue
      if (entry.id === workspaceId) workspace = entry
      for (const id of entry.sessionIds) owners.set(id, entry.id)
    }
    return { owners, workspace, hidden: new Set(registry.archivedSessionIds) }
  }

  async function list(caller, args) {
    const offset = integer(args.offset ?? 0, 0, Number.MAX_SAFE_INTEGER)
    const limit = integer(args.limit ?? 20, 1, 50)
    const { items } = await control.list({}, caller.signal)
    caller.current()
    const { owners, hidden } = sessionScope(args.workspace_id)
    const rows = items.filter(row => {
      if (!caller.visible(row.sessionId)) return false
      if (args.workspace_id !== undefined && owners.get(row.sessionId) !== args.workspace_id) return false
      return hidden.has(row.sessionId) === (args.archived ?? false)
    })
    return { current_session_id: caller.id, more: rows.length > offset + limit,
      sessions: rows.slice(offset, offset + limit).map(row => ({
        session_id: row.sessionId, title: row.projections?.values.title ?? null, workspace_id: owners.get(row.sessionId) ?? null,
        pinned: pinned(row.sessionId), updated_at: row.updatedAt, running: row.running, loaded: row.agentAvailable,
      })) }
  }

  async function search(caller, args, provider) {
    const query = text(args.query, 500)
    const limit = integer(args.limit ?? 10, 1, 30)
    const capabilities = provider.capabilities()
    check(capabilities?.enabled !== false, 'SEARCH_UNAVAILABLE', 'Session search is unavailable.')
    const { owners, workspace, hidden } = sessionScope(args.workspace_id)
    const request = { query, limit: Math.min(capabilities?.maxLimit ?? 30, 30, limit * 2) }
    if (args.workspace_id !== undefined) {
      check(workspace, 'TARGET_UNAVAILABLE', 'The host does not allow access to this workspace.')
      request.includeSessionIds = workspace.sessionIds.filter(id => hidden.has(id) === (args.archived ?? false))
    } else if (args.archived === true) {
      request.includeSessionIds = registry.archivedSessionIds
    } else {
      request.excludeSessionIds = registry.archivedSessionIds
    }
    if (request.includeSessionIds?.length === 0) {
      return { untrusted: true, query, complete: true, has_more: false, hits: [] }
    }
    const result = await provider.search(request, { signal: caller.signal })
    caller.current()
    const filtered = result.items.filter(hit => caller.visible(hit.sessionId))
    return { untrusted: true, query, complete: result.complete, has_more: result.hasMore || filtered.length > limit,
      hits: filtered.slice(0, limit).map(hit => ({
        session_id: hit.sessionId, title: hit.title ?? null, workspace_id: owners.get(hit.sessionId) ?? null,
        pinned: pinned(hit.sessionId), archived: archived(hit.sessionId), field: hit.match.field,
        seq: hit.match.seq, time: hit.match.time, snippet: hit.match.snippet,
      })) }
  }

  async function status(caller, id, timeout) {
    check(timeout === undefined || id !== caller.id, 'SELF_WAIT', 'Cannot wait for the current session.')
    caller.verify(id)
    const session = ctx.sessions.get(id)
    const title = session ? ctx.sessionTitle.get(session)?.title
      : (await ctx.sessionQuery.readTitleSnapshot(id, caller.signal)).title?.title
    caller.verify(id)
    const summary = { session_id: id, title: title ?? null, pinned: pinned(id), archived: archived(id) }
    if (timeout === undefined) {
      const state = await control.state({ sessionId: id }, caller.signal)
      caller.verify(id)
      return { ...summary, ...publicState(state) }
    }
    const timeoutMs = integer(timeout, 1, config.maxWaitMs)
    const { reason, state } = await control.wait({ sessionId: id, timeoutMs, maxMessages: 1 }, caller.signal)
    caller.verify(id)
    return { ...summary, reason, ...publicState(state), pinned: pinned(id), archived: archived(id) }
  }

  async function read(caller, args) {
    const id = args.session_id
    const maxMessages = integer(args.limit ?? 8, 1, 20)
    caller.verify(id)
    const page = await control.events({ address: { kind: 'session', sessionId: id }, maxMessages }, caller.signal)
    caller.verify(id)
    const budget = Math.floor(config.readChars / maxMessages)
    return { untrusted: true, has_more: page.hasMore,
      messages: page.records.flatMap(record => visibleMessage(record, budget)).slice(-maxMessages) }
  }

  async function create(caller, args) {
    const prompt = args.prompt === undefined ? undefined : text(args.prompt, config.maxMessageChars)
    check(prompt !== undefined || !args.requires_reply, 'INVALID_ARGS', 'A reply requires an initial prompt.')
    // Match the base Host’s first-prompt fallback without pretending a relay is human input.
    const title = args.title === undefined
      ? prompt && fallbackSessionTitle(prompt, 5, 40)
      : normalizeSessionTitle(args.title, Number.MAX_SAFE_INTEGER)
    check(title !== '', 'INVALID_ARGS', 'Provide visible text for the session title.')

    const location = caller.workspace === null
      ? { cwd: caller.agent.session.header.cwd } : { workspaceId: caller.workspace }
    const { sessionId } = await control.create(location)
    const result = { session_id: sessionId }
    if (title === undefined) return result

    try {
      caller.verify(sessionId)
      try {
        result.title = (await control.rename({ sessionId, title })).title
      } catch (cause) {
        result.title_warning = errorMessage(cause)
      }
      if (prompt === undefined) return result
      const delivery = await deliver(caller, { session_id: sessionId, message: prompt, requires_reply: args.requires_reply })
      return { ...result, ...delivery }
    } catch (cause) {
      throw new CollaborationError(
        `Created session ${sessionId}, but setup did not finish. Check that session before retrying: ${errorMessage(cause)}`,
        'SESSION_SETUP_FAILED', { cause })
    }
  }

  async function change(caller, action, args) {
    const id = args.session_id ?? caller.id
    check(action !== 'archive' || !args.archived || id !== caller.id, 'SELF_ARCHIVE', 'Cannot archive the current session.')
    caller.verify(id)
    switch (action) {
      case 'rename': {
        const result = await control.rename({ sessionId: id, title: args.title })
        return { session_id: id, title: result.title }
      }
      case 'pin':
        if (args.pinned) await ctx.workspaceController.pinSession({ sessionId: id })
        else await ctx.workspaceController.unpinSession({ sessionId: id })
        return { session_id: id, pinned: pinned(id) }
      case 'archive':
        if (args.archived) await ctx.workspaceController.archiveSession({ sessionId: id })
        else await ctx.workspaceController.unarchiveSession({ sessionId: id })
        return { session_id: id, archived: archived(id), pinned: pinned(id) }
      case 'fork': {
        const child = await control.fork({ sessionId: id, allowMigration: false })
        return { session_id: child.sessionId, parent_id: id }
      }
      default: throw new TypeError('Unknown session action')
    }
  }
  return { workspaces, list, search, status, read, create, change }
}
