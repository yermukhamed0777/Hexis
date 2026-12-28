// Vercel production builds wait for GitHub CI on this exact push to main.
// No production bypass or configurable endpoint is exposed.
import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const REPO = 'yermukhamed0777/Hexis'
const WORKFLOW = 'ci.yml'
const API_BASE = 'https://api.github.com/repos/' + REPO + '/actions/workflows/' + WORKFLOW + '/runs'
const SHA_RE = /^[a-f0-9]{40}$/
const DEFAULT_TIMEOUT_MS = 12 * 60_000
const DEFAULT_POLL_MS = 30_000
const REQUEST_TIMEOUT_MS = 15_000

export async function verifyGitHubCi({
  env = process.env,
  fetchImpl = globalThis.fetch,
  sleepImpl = delay,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  pollMs = DEFAULT_POLL_MS,
} = {}) {
  if (env.VERCEL_ENV !== 'production') {
    return { gated: false, reason: env.VERCEL_ENV ? 'non-production (' + env.VERCEL_ENV + ')' : 'local' }
  }
  const sha = env.VERCEL_GIT_COMMIT_SHA
  if (typeof sha !== 'string' || !SHA_RE.test(sha)) {
    throw new Error('Production build requires a valid 40-character lowercase hex VERCEL_GIT_COMMIT_SHA')
  }
  const url = new URL(API_BASE)
  url.search = new URLSearchParams({
    head_sha: sha,
    branch: 'main',
    event: 'push',
    per_page: '10',
  }).toString()

  const deadline = Date.now() + timeoutMs
  for (;;) {
    let response
    try {
      response = await fetchImpl(url, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'hexis-verified-build',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (err) {
      throw new Error('Cannot reach GitHub CI API: ' + (err instanceof Error ? err.message : String(err)))
    }
    if (!response || !response.ok) {
      throw new Error('Cannot verify GitHub CI: HTTP ' + (response?.status ?? 'unknown'))
    }
    let payload
    try {
      payload = await response.json()
    } catch {
      throw new Error('Malformed GitHub CI response: invalid JSON')
    }
    if (!payload || !Array.isArray(payload.workflow_runs)) {
      throw new Error('Malformed GitHub CI response: missing workflow_runs array')
    }

    const matching = payload.workflow_runs.filter((run) => {
      if (!run || typeof run !== 'object') return false
      if (run.head_sha !== sha) return false
      if (run.head_branch !== 'main') return false
      if (run.event !== 'push') return false
      if (run.repository?.full_name && run.repository.full_name !== REPO) return false
      return true
    })

    const completed = matching.find((run) => run.status === 'completed')
    if (completed) {
      if (completed.conclusion !== 'success') {
        throw new Error('GitHub CI did not succeed for ' + sha + ': conclusion=' + (completed.conclusion ?? 'unknown'))
      }
      return { gated: true, sha, runId: completed.id ?? null, conclusion: completed.conclusion }
    }

    if (Date.now() >= deadline) {
      throw new Error('Timed out waiting for GitHub CI on main push ' + sha)
    }
    const remaining = Math.max(0, deadline - Date.now())
    await sleepImpl(Math.min(pollMs, remaining))
  }
}

export function runAppBuild() {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const res = spawnSync(npmCmd, ['run', 'build'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (res.error) throw res.error
  if (res.status !== 0) {
    throw new Error('Application build failed with exit code ' + res.status)
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) {
  const shouldBuild = process.argv.includes('--run-build')
  await verifyGitHubCi()
  if (shouldBuild) {
    runAppBuild()
  }
}
