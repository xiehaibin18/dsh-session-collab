import { join } from 'node:path'
import { realpath } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

export const inject = ['tools', 'agents', 'sessionController', 'workspaceRegistry', 'webServer', 'approval', 'sessionPersistence']

export function apply(ctx) {
  const home = process.env.COLLAB_FIXTURE
  assert.ok(home && home === process.env.HOME && join(home, 'host') === process.env.DSH_HOME)
  const jobs = new Map()
  const outcomes = []
  const approvals = []
  let policy = 'allow'
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name !== 'session_pin' || policy === 'allow') return next()
    return { kind: policy, reason: 'Test the host policy' }
  }, { prepend: true })
  ctx.on('approval/request', async req => {
    approvals.push(req.toolName)
    return 'allowed-once'
  }, { prepend: true })
  ctx.on('llm/stream', async function* (request) {
    const job = !request.purpose && jobs.get(request.sessionId)
    if (job) {
      jobs.delete(request.sessionId)
      try { await job() } catch (error) { outcomes.push(error) }
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'fixture answer' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'fixture answer' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, { prepend: true })

  const signal = AbortSignal.timeout(55000)
  const control = ctx.sessionController
  async function run() {
    const stage = process.env.COLLAB_STAGE
    const workspace = async (folder, title) => {
      const path = await realpath(join(home, folder))
      return ctx.workspaceRegistry.list().find(w => ctx.workspaceRegistry.environments.mainDirectory(w.defaultEnvironmentId) === path)
        ?? await ctx.workspaceRegistry.create(path, title)
    }
    const wa = await workspace('testA', 'A')
    const wb = await workspace('testB', 'B')
    const restore = JSON.parse(process.env.COLLAB_RESTORE)
    const create = async (workspaceId, agentPreset) => (await control.create({ workspaceId, agentPreset })).sessionId
    if (stage === 'restore') {
      const found = await control.resolveAgent(restore.a)
      if ('error' in found) throw found.error
    }
    const a = restore.a ?? await create(wa.id)
    const b = restore.b ?? await create(wa.id)
    const c = restore.c ?? await create(wb.id)
    const caller = ctx.agents.get(a)
    const target = ctx.agents.get(b)
    const op = async (agent, name, args = {}, reject = false) => {
      const call = { type: 'tool-call', id: randomUUID(), name: 'session_' + name, arguments: JSON.stringify(args) }
      const result = (await ctx.tools.execute({ agent, calls: [call], signal })).results[0].result
      const rendered = result.content.map(part => part.text).join('')
      assert.equal(Boolean(result.isError), reject, name + ': ' + rendered)
      return reject ? rendered : JSON.parse(rendered)
    }
    const price = agent => {
      const specs = ctx.tools.getAll(agent).map(({ name, description, parameters }) => ({ name, description, parameters }))
      return Math.ceil(JSON.stringify(specs).length / 4) + 4
    }
    if (stage === 'restore') {
      assert.equal(ctx.agents.get(b), undefined)
      const log = await op(caller, 'receipt', { session_id: b, message_id: restore.message })
      assert.equal(log.status, 'completed')
      assert.equal(log.reply_id, restore.linked)
      assert.equal(ctx.agents.get(b), undefined)
      const ids = (await op(caller, 'list')).sessions.map(row => row.session_id)
      assert.equal((await op(caller, 'status', { session_id: restore.launch.session_id })).title, 'Migration checks')
      assert.equal((await op(caller, 'receipt', restore.launch)).status, 'completed')
      assert.ok([a, b, c].every(id => ids.includes(id)))
      assert.equal((await op(caller, 'status', { session_id: c })).session_id, c)
      jobs.set(a, async () => {
        const id = (await op(caller, 'send', { session_id: c, message: 'cold session' })).message_id
        await ctx.agents.get(c).whenIdle()
        const read = await op(caller, 'receipt', { session_id: c, message_id: id, wait_reply_ms: 5 })
        assert.equal(read.status, 'completed')
        assert.equal(read.timed_out, true)
      })
      await control.prompt({ sessionId: a, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text: 'cross-workspace send' }] }, signal)
      await caller.whenIdle()
      if (outcomes.length) throw outcomes[0]
      assert.ok(!jobs.size)
      assert.deepEqual(approvals, [])
      return 'cold receipt, linked reply, cross-workspace delivery and timeout'
    }
    const ptc = ctx.agents.get(await create(wa.id, 'ptc'))
    const measure = { native: price(caller), ptc: price(ptc) }
    if (stage === 'baseline') return measure
    const ptcCode = 'inspect(await tools.session_list({limit:1}), await tools.session_create({title:"PTC worker"}))'
    const ptcCall = { type: 'tool-call', id: randomUUID(), name: 'run_code',
      arguments: JSON.stringify({ description: 'Create an isolated named session', code: ptcCode }) }
    const ptcResult = (await ctx.tools.execute({ agent: ptc, calls: [ptcCall], signal })).results[0].result
    assert.ok(!ptcResult.isError && JSON.stringify(ptcResult.content).includes(ptc.id), JSON.stringify(ptcResult.content))
    assert.ok(JSON.stringify(ptcResult.content).includes('PTC worker'))
    const result = []
    const toB = { session_id: b }
    const toA = { session_id: a }
    const mark = value => result.push(value)
    jobs.set(a, async () => {
      const rows = await op(caller, 'list')
      assert.ok(rows.sessions.some(row => row.session_id === b))
      assert.ok(rows.sessions.some(row => row.session_id === c && row.workspace_id === wb.id))
      assert.deepEqual((await op(caller, 'workspaces')).map(w => w.workspace_id).sort(), [wa.id, wb.id].sort())
      await op(caller, 'read', { session_id: c })
      await op(caller, 'wait', { ...toA, timeout_ms: 1 }, true)
      await op(caller, 'archive', { ...toA, archived: true }, true)
      assert.equal((await op(caller, 'rename', { title: 'Coordinator' })).session_id, a)
      policy = 'deny'
      await op(caller, 'pin', { ...toB, pinned: true }, true)
      assert.equal(ctx.workspaceRegistry.pinnedSessionIds.includes(b), false)
      assert.deepEqual(approvals, [])
      policy = 'ask'
      assert.equal((await op(caller, 'pin', { ...toB, pinned: true })).pinned, true)
      assert.deepEqual(approvals.splice(0), ['session_pin'])
      policy = 'allow'
      mark('cross-workspace, self rename, host deny and ask once')
      const before = [...wa.sessionIds]
      await op(caller, 'create', { title: '   ', prompt: 'must not run' }, true)
      await op(caller, 'create', { title: '\u200b' }, true)
      await op(caller, 'create', { title: 'unused', prompt: '  ' }, true)
      await op(caller, 'create', { prompt: 'x'.repeat(8001) }, true)
      await op(caller, 'create', { requires_reply: true }, true)
      assert.deepEqual(wa.sessionIds, before)
      const child = await op(caller, 'create')
      assert.ok(wa.sessionIds.includes(child.session_id))
      assert.equal((await op(caller, 'status', child)).title, null)
      const named = await op(caller, 'create', { title: '  Future   work  ' })
      assert.equal(named.title, 'Future work')
      assert.equal(named.message_id, undefined)
      const idle = await op(caller, 'status', { session_id: named.session_id })
      assert.equal(idle.title, named.title)
      assert.equal(idle.running, false)
      assert.deepEqual(await op(ctx.agents.get(named.session_id), 'inbox'), [])

      const launch = await op(caller, 'create', { title: 'Migration checks', prompt: 'Review the migration', requires_reply: true })
      assert.equal(launch.status, 'accepted')
      const worker = ctx.agents.get(launch.session_id)
      await worker.whenIdle()
      const address = { session_id: launch.session_id }
      assert.equal((await op(caller, 'status', address)).title, 'Migration checks')
      const messages = await op(worker, 'inbox')
      assert.equal(messages.length, 1)
      assert.equal(messages[0].id, launch.message_id)
      assert.equal(messages[0].conversation_id, launch.conversation_id)
      assert.equal(messages[0].sender, a)
      assert.equal(messages[0].requested, true)
      const task = await op(caller, 'read', address)
      assert.ok(task.messages.some(row => row.sender_session_id === a && row.text.endsWith('Review the migration')))
      assert.ok(task.messages.some(row => row.role === 'assistant' && row.text === 'fixture answer'))
      const ack = await op(worker, 'reply', { ...toA, reply_to: launch.message_id, message: 'checked' })
      const initial = await op(caller, 'receipt', { ...address, message_id: launch.message_id })
      assert.equal(initial.status, 'completed')
      assert.equal(initial.reply_id, ack.message_id)
      assert.equal(ack.conversation_id, launch.conversation_id)
      restore.launch = { ...address, message_id: launch.message_id }

      const auto = await op(caller, 'create', { prompt: 'Check the latest schema changes before deployment' })
      assert.equal(auto.title, 'Check the latest schema changes')
      await ctx.agents.get(auto.session_id).whenIdle()
      assert.equal((await op(caller, 'status', { session_id: auto.session_id })).title, auto.title)
      mark('empty, title, prompt, first turn, reply, invalid inputs')
      assert.equal((await op(caller, 'pin', { ...toB, pinned: true })).pinned, true)
      assert.equal((await op(caller, 'pin', { ...toB, pinned: false })).pinned, false)
      await op(caller, 'rename', { ...toB, title: 'Worker' })
      assert.equal((await op(caller, 'status', toB)).title, 'Worker')
      mark('create, pin, unpin, rename, status')
      let linked
      jobs.set(b, async () => {
        const [incoming] = await op(target, 'inbox')
        assert.equal(incoming.sender, a)
        assert.equal(incoming.requested, true)
        const onward = await op(target, 'send', { session_id: c, message: 'continued request' })
        assert.equal(onward.status, 'accepted')
        await op(target, 'reply', { ...toA, reply_to: 'forged', message: 'no' }, true)
        const params = { ...toA, reply_to: incoming.id, message: 'ready' }
        linked = await op(target, 'reply', params)
      })
      const sent = await op(caller, 'send', { ...toB, message: 'find me', requires_reply: true })
      assert.equal(sent.status, 'accepted')
      const key = { ...toB, message_id: sent.message_id }
      const receipt = await op(caller, 'receipt', { ...key, wait_reply_ms: 3000 })
      await target.whenIdle()
      if (outcomes.length) throw outcomes[0]
      assert.equal(receipt.reply_id, linked.message_id, JSON.stringify({ receipt, next: await op(caller, 'receipt', key) }))
      assert.equal(linked.reply_to, key.message_id)
      assert.equal(linked.conversation_id, sent.conversation_id)
      assert.notEqual(linked.conversation_id, undefined)
      Object.assign(restore, { message: key.message_id, linked: linked.message_id })
      assert.equal((await op(caller, 'receipt', key)).status, 'completed')
      assert.equal((await op(caller, 'wait', { ...toB, timeout_ms: 1000 })).reason, 'idle')
      const history = await op(caller, 'read', toB)
      assert.ok(history.messages.some(item => item.sender_session_id === a && item.text.includes('find me')
        && item.text.includes(sent.conversation_id) && item.text.includes(wa.id)))
      assert.ok(history.messages.some(item => item.role === 'assistant' && item.text === 'fixture answer'))
      mark('steer, ID attribution, onward send, linked reply, wait and read')
      const fork = await op(caller, 'fork', toB)
      assert.ok(wa.sessionIds.includes(fork.session_id))
      assert.deepEqual(await op(ctx.agents.get(fork.session_id), 'inbox'), [])
      const followup = await op(caller, 'reply', { ...toB, reply_to: receipt.reply_id, message: 'follow up', requires_reply: true })
      assert.equal(followup.conversation_id, sent.conversation_id)
      await target.whenIdle()
      const [next] = await op(target, 'inbox')
      assert.equal(next.requested, true)
      assert.equal(next.id, followup.message_id)
      const again = await op(caller, 'reply', { ...toB, reply_to: linked.message_id, message: 'more' })
      await target.whenIdle()
      assert.notEqual(again.message_id, followup.message_id)
      const latest = await op(target, 'receipt', { ...toA, message_id: linked.message_id })
      assert.equal(latest.reply_id, again.message_id)
      await op(caller, 'pin', { ...toB, pinned: true })
      await op(caller, 'archive', { ...toB, archived: true })
      assert.equal(ctx.workspaceRegistry.pinnedSessionIds.includes(b), false)
      assert.equal((await op(caller, 'list', { archived: true })).sessions[0].session_id, b)
      await op(caller, 'send', { ...toB, message: 'fail' }, true)
      assert.equal((await op(caller, 'archive', { ...toB, archived: false })).archived, false)
      mark('fork isolation, archive, restore')
    })
    await control.prompt({ sessionId: a, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text: 'start' }] }, signal)
    await caller.whenIdle()
    if (outcomes.length) throw outcomes[0]
    assert.ok(!jobs.size, 'The mock provider was not reached')
    assert.equal(result.length, 5)
    assert.deepEqual(approvals, [])
    await ctx.sessionPersistence.flush()
    return { result, extraApprovals: approvals.length, measure, restore: { ...restore, a, b, c, wa: wa.id, wb: wb.id } }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', auth: 'required', path: '/collab-test',
    async handler(_, response) {
      try { response.end(JSON.stringify(await run())) }
      catch (error) { response.statusCode = 500; response.end(error.stack) }
    },
  }))
}
