import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { verifyGitHubCi } from '../scripts/verified-build.mjs'

const root = resolve(import.meta.dirname, '..')
const vercelConfig = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'))
assert.equal(vercelConfig.buildCommand, 'npm run build:vercel', 'vercel.json must invoke npm run build:vercel')

const VALID_SHA = '47f2120ae9abe668361aac4a3b3c74d432f1d0dd'
const OTHER_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const distDir = join(root, 'dist')

function cleanDist() {
  rmSync(distDir, { recursive: true, force: true })
}

const workTmp = join(tmpdir(), 'hexis-vb-test-' + process.pid + '-' + Date.now())
mkdirSync(workTmp, { recursive: true })
const preloadPath = join(workTmp, 'mock-fetch.mjs')
writeFileSync(preloadPath, [
  "const mode = process.env.HEXIS_TEST_FETCH_MODE || 'success'",
  "const sha = process.env.VERCEL_GIT_COMMIT_SHA || ''",
  "globalThis.fetch = async (url) => {",
  "  const s = String(url)",
  "  if (!s.startsWith('https://api.github.com/repos/yermukhamed0777/Hexis/actions/workflows/ci.yml/runs')) throw new Error('Unexpected fetch URL: ' + s)",
  "  if (mode === 'http500') return { ok: false, status: 500, json: async () => ({}) }",
  "  if (mode === 'malformed_json') return { ok: true, status: 200, json: async () => { throw new SyntaxError('bad json') } }",
  "  if (mode === 'malformed_shape') return { ok: true, status: 200, json: async () => ({ nope: true }) }",
  "  if (mode === 'failure') return { ok: true, status: 200, json: async () => ({ workflow_runs: [{ id: 1, head_sha: sha, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'failure', repository: { full_name: 'yermukhamed0777/Hexis' } }] }) }",
  "  if (mode === 'cancelled') return { ok: true, status: 200, json: async () => ({ workflow_runs: [{ id: 2, head_sha: sha, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'cancelled', repository: { full_name: 'yermukhamed0777/Hexis' } }] }) }",
  "  if (mode === 'wrong_commit') return { ok: true, status: 200, json: async () => ({ workflow_runs: [{ id: 3, head_sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success', repository: { full_name: 'yermukhamed0777/Hexis' } }] }) }",
  "  if (mode === 'success') return { ok: true, status: 200, json: async () => ({ workflow_runs: [{ id: 4, head_sha: sha, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success', repository: { full_name: 'yermukhamed0777/Hexis' } }] }) }",
  "  throw new Error('Unknown mock mode: ' + mode)",
  "}",
].join('\n'), 'utf8')

const preloadUrl = pathToFileURL(preloadPath).href

function runConfiguredBuild(extraEnv) {
  cleanDist()
  const [cmd, ...args] = vercelConfig.buildCommand.split(' ')
  const bin = process.platform === 'win32' && cmd === 'npm' ? 'npm.cmd' : cmd
  const env = { ...process.env, ...extraEnv }
  if (extraEnv.HEXIS_TEST_FETCH_MODE) {
    env.NODE_OPTIONS = '--import=' + preloadUrl
  } else {
    delete env.NODE_OPTIONS
  }
  return spawnSync(bin, args, {
    cwd: root,
    env,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  })
}

try {
  await assert.rejects(
    () => verifyGitHubCi({
      env: { VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: VALID_SHA },
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ workflow_runs: [{ head_sha: VALID_SHA, head_branch: 'main', event: 'push', status: 'in_progress', conclusion: null }] }) }),
      sleepImpl: async () => {},
      timeoutMs: 15, pollMs: 5,
    }),
    /Timed out waiting for GitHub CI/,
    'pending runs must time out cleanly'
  )

  await assert.rejects(
    () => verifyGitHubCi({
      env: { VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: VALID_SHA },
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ workflow_runs: [{ head_sha: OTHER_SHA, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success' }] }) }),
      sleepImpl: async () => {},
      timeoutMs: 15, pollMs: 5,
    }),
    /Timed out waiting for GitHub CI/,
    'wrong commit must not satisfy production gate'
  )

  await assert.rejects(
    () => verifyGitHubCi({
      env: { VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: VALID_SHA },
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ workflow_runs: [{ head_sha: VALID_SHA, head_branch: 'feature', event: 'pull_request', status: 'completed', conclusion: 'success' }] }) }),
      sleepImpl: async () => {},
      timeoutMs: 15, pollMs: 5,
    }),
    /Timed out waiting for GitHub CI/,
    'wrong branch/event must not satisfy production gate'
  )

  const negCases = [
    ['missing_sha', { VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: '' }, /40-character/],
    ['malformed_sha', { VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: 'not-a-sha' }, /40-character/],
    ['failed_ci', { VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: VALID_SHA, HEXIS_TEST_FETCH_MODE: 'failure' }, /conclusion=failure/],
    ['cancelled_ci', { VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: VALID_SHA, HEXIS_TEST_FETCH_MODE: 'cancelled' }, /conclusion=cancelled/],
    ['http500', { VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: VALID_SHA, HEXIS_TEST_FETCH_MODE: 'http500' }, /HTTP 500/],
    ['malformed_json', { VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: VALID_SHA, HEXIS_TEST_FETCH_MODE: 'malformed_json' }, /invalid JSON/],
    ['malformed_shape', { VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: VALID_SHA, HEXIS_TEST_FETCH_MODE: 'malformed_shape' }, /missing workflow_runs/],
  ]

  for (const [name, envObj, errRe] of negCases) {
    const r = runConfiguredBuild(envObj)
    assert.notEqual(r.status, 0, name + ': expected non-zero exit')
    assert.match(r.stderr + r.stdout, errRe, name + ': expected error matching ' + errRe)
    assert.equal(existsSync(join(distDir, 'index.html')), false, name + ': must NOT produce dist/index.html')
  }

  const prevRes = runConfiguredBuild({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_SHA: '' })
  assert.equal(prevRes.status, 0, 'preview build failed: ' + prevRes.stderr)
  assert.equal(existsSync(join(distDir, 'index.html')), true, 'preview build must produce dist/index.html')

  const ciRes = runConfiguredBuild({ VERCEL_ENV: '', CI: 'true' })
  assert.equal(ciRes.status, 0, 'CI build failed: ' + ciRes.stderr)
  assert.equal(existsSync(join(distDir, 'index.html')), true, 'CI build must produce dist/index.html')

  const prodRes = runConfiguredBuild({ VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: VALID_SHA, HEXIS_TEST_FETCH_MODE: 'success' })
  assert.equal(prodRes.status, 0, 'production build failed: ' + prodRes.stderr)
  assert.equal(existsSync(join(distDir, 'index.html')), true, 'production build must produce dist/index.html')

  console.log('verified-build integration suite: 13/13 PASS (real vercel.json buildCommand)')
} finally {
  rmSync(workTmp, { recursive: true, force: true })
}
