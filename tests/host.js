import { mkdtemp, mkdir, writeFile, realpath, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import assert from 'node:assert/strict'

const root = await realpath(process.argv[2])
const plugin = resolve(import.meta.dirname, '..')
const binary = join(root, 'apps/cli/lib/dsh-web-aot')
const home = await mkdtemp(join(tmpdir(), 'collab-smoke-'))
const dsh = join(home, 'host')
const env = { HOME: home, TMPDIR: home, DSH_HOME: dsh, DSH_AGENTS_HOME: join(home, 'agents'),
  PATH: '', DSH_TELEMETRY_DISABLED: '1', DSH_PERMISSION_MODE: 'read-only', COLLAB_FIXTURE: home }
async function checkHost(stage, restore) {
  const patch = join(home, 'probe.patch.json')
  const [bundle] = Bun.YAML.parse(await Bun.file(join(plugin, 'cordis.patch.yml')).text())
  const tools = stage === 'baseline' ? [] : [bundle.insert[0]]
  await writeFile(patch, JSON.stringify([{ id: 'cua-macos', disabled: true }, { insert: [
    ...tools,
    { id: 'session-test-fixture', name: join(plugin, 'tests/probe.js') },
  ] }]))
  env.COLLAB_STAGE = stage
  env.COLLAB_RESTORE = JSON.stringify(restore ?? {})
  const host = spawn(binary, ['web', '--patch', patch, '--host', '127.0.0.1', '--port', '0', '--no-open'], { cwd: home, env })
  const exit = once(host, 'exit')
  const lines = createInterface({ input: host.stdout })
  const timeout = setTimeout(() => host.kill('SIGKILL'), 60000)
  const started = Promise.withResolvers()
  let log = ''
  host.stderr.on('data', bytes => { log = (log + bytes.toString()).slice(-8000) })
  lines.on('line', line => {
    if (line.startsWith('dsh web: http://127.0.0.1:')) started.resolve(new URL(line.slice(9)))
    else log = (log + line + '\n').slice(-8000)
  })
  try {
    const url = await Promise.race([started.promise, exit.then(() => { throw new Error(log) })])
    const login = await fetch(url, { redirect: 'manual' })
    assert.equal(login.status, 303)
    const cookie = login.headers.get('set-cookie').split(';')[0]
    const response = await fetch(new URL('/collab-test', url), { headers: { cookie }, signal: AbortSignal.timeout(45000) })
    const body = await response.text()
    assert.equal(response.status, 200, body)
    return JSON.parse(body)
  } catch (error) { console.error(log); throw error } finally {
    host.kill('SIGTERM')
    await exit
    clearTimeout(timeout)
    lines.close()
  }
}
try {
  execFileSync(process.execPath, ['--tsconfig-override=/dev/null', join(root, 'apps/swift-shell/script/link_bun_profile.mjs'), root, dsh], { cwd: home })
  const local = join(dsh, 'profiles/node_modules/@local')
  await mkdir(local, { recursive: true })
  await symlink(plugin, join(local, 'dsh-session-collab'), 'dir')
  for (const path of ['testA', 'testB']) await mkdir(join(home, path))
  const before = await checkHost('baseline')
  const after = await checkHost('active')
  const restart = await checkHost('restore', after.restore)
  console.log({ before, after: after.measure, checks: after.result, extraApprovals: after.extraApprovals, restart })
} finally {
  assert.equal(await realpath(home), join(await realpath(tmpdir()), home.slice(home.lastIndexOf('/') + 1)))
  await rm(home, { recursive: true })
}
