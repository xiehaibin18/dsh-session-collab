import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { apply, inject } from '../index.js'

async function fixture(available = true) {
  const tools = new Map()
  const agent = { id: 'a' }
  const calls = []
  const capabilities = { enabled: true, maxLimit: 12 }
  const match = { field: 'prompt', seq: 7, time: 42, snippet: 'migration' }
  const registry = {
    list: () => [{ id: 'one', sessionIds: ['a', 'old'] }, { id: 'two', sessionIds: ['b'] },
      { id: 'private', sessionIds: ['hidden'] }],
    pinnedSessionIds: ['a'], archivedSessionIds: ['old'],
  }
  const sessionSearch = {
    capabilities: () => capabilities,
    async search(request, { signal }) {
      signal.throwIfAborted()
      calls.push(request)
      const ids = ['hidden', 'a', 'old', 'b'].filter(id =>
        (!request.includeSessionIds || request.includeSessionIds.includes(id)) && !request.excludeSessionIds?.includes(id))
      return { items: ids.slice(0, request.limit).map(sessionId => ({ sessionId, match })),
        complete: false, hasMore: ids.length > request.limit }
    },
  }
  let dispose
  await apply({
    agents: new Map([[agent.id, agent]]), workspaceRegistry: registry,
    remoteAccess: { allows: ({ kind, id }) => kind === 'workspace' ? id !== 'private' : id !== 'hidden' },
    sessionProjections: { register() {} }, on() {},
    tools: { register(tool) {
      tools.set(tool.name, tool)
      return () => tools.delete(tool.name)
    } },
    inject(keys, activate) {
      assert.deepEqual(keys, ['sessionSearch'])
      if (available) activate({ sessionSearch, effect(start) { dispose = start() } })
    },
  }, { maxWaitMs: 30000 })
  const search = args => tools.get('session_search').execute({ query: 'migration', ...args },
    { agent, signal: new AbortController().signal })
  return { tools, search, calls, capabilities, registry, dispose }
}

test('search is optional and unregisters independently', async () => {
  assert.ok(!inject.includes('sessionSearch'))
  const absent = await fixture(false)
  assert.ok(absent.tools.has('session_list'))
  assert.ok(!absent.tools.has('session_search'))
  const { tools, dispose } = await fixture()
  assert.ok(tools.has('session_search'))
  dispose()
  assert.ok(!tools.has('session_search'))
  assert.ok(tools.has('session_list'))
})

test('search separates active and archived sessions and hides denied hits', async () => {
  const { search, calls } = await fixture()
  const active = await search()
  assert.deepEqual(calls[0], { query: 'migration', limit: 12, excludeSessionIds: ['old'] })
  assert.deepEqual(active.hits.map(hit => hit.session_id), ['a', 'b'])
  assert.deepEqual(active.hits[0], { session_id: 'a', title: null, workspace_id: 'one', pinned: true,
    archived: false, field: 'prompt', seq: 7, time: 42, snippet: 'migration' })
  assert.equal(active.complete, false)
  assert.equal(active.has_more, false)
  const archived = await search({ archived: true })
  assert.deepEqual(calls[1].includeSessionIds, ['old'])
  assert.deepEqual(archived.hits.map(hit => hit.archived), [true])
  const page = await search({ limit: 1 })
  assert.equal(calls[2].limit, 2)
  assert.equal(page.has_more, true)
  assert.deepEqual(page.hits, active.hits.slice(0, 1))
})

test('workspace search restricts index requests and skips empty selections', async () => {
  const { search, calls, registry } = await fixture()
  await search({ workspace_id: 'one' })
  await search({ workspace_id: 'one', archived: true })
  assert.deepEqual(calls.map(call => call.includeSessionIds), [['a'], ['old']])
  const empty = { untrusted: true, query: 'migration', complete: true, has_more: false, hits: [] }
  assert.deepEqual(await search({ workspace_id: 'two', archived: true }), empty)
  registry.archivedSessionIds = []
  assert.deepEqual(await search({ archived: true }), empty)
  for (const workspace_id of ['private', 'missing']) {
    await assert.rejects(search({ workspace_id }), { code: 'TARGET_UNAVAILABLE' })
  }
  assert.equal(calls.length, 2)
})

test('invalid searches and disabled providers never query the index', async () => {
  const { search, calls, capabilities } = await fixture()
  for (const args of [{ query: ' ' }, { query: 'x'.repeat(501) }, { limit: 0 }, { limit: 31 }]) {
    await assert.rejects(search(args), { code: 'INVALID_ARGS' })
  }
  capabilities.enabled = false
  await assert.rejects(search(), { code: 'SEARCH_UNAVAILABLE' })
  assert.equal(calls.length, 0)
})
