import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Test-only Bun resolver so standalone `bun test` resolves @deepseek-ai/* peerDependencies
// against the active DSH_HOME profile without adding untracked symlinks to node_modules.
if (typeof Bun !== 'undefined' && typeof Bun.plugin === 'function') {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const anchor = join(home, 'profiles', 'package.json')
  const profileModules = join(home, 'profiles', 'node_modules')
  if (existsSync(profileModules)) {
    const req = createRequire(anchor)
    Bun.plugin({
      name: 'dsh-session-collab-test-sdk-resolver',
      setup(build) {
        build.onResolve({ filter: /^@deepseek-ai\// }, (args) => {
          try {
            return { path: req.resolve(args.path) }
          } catch {
            return undefined
          }
        })
      },
    })
  }
}
