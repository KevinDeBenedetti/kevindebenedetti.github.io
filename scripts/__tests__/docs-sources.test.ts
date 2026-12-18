// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  describeChanges,
  listDocsSources,
  readSyncState,
  serializeSyncState,
  syncStateOf,
  writeSyncState,
  type DocsSource,
} from '../docs-sources'

const roots: string[] = []

/** Creates a throwaway repo root holding `files` (path → content). */
function repo(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'docs-sources-'))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function apiRepo(name: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    full_name: `owner/${name}`,
    clone_url: `https://example.com/owner/${name}.git`,
    description: `About ${name}`,
    default_branch: 'main',
    archived: false,
    disabled: false,
    fork: false,
    ...overrides,
  }
}

/** The GitHub the tests list from: an API at a host of their own. */
const github = { owner: 'owner', apiUrl: 'https://api.example.com' }

/** Answers GitHub API calls from `routes` (URL path → JSON body, or a status), on `github.apiUrl` only. */
function stubGitHub(routes: Record<string, unknown>): void {
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const { origin, pathname } = new URL(String(input))
    if (origin !== github.apiUrl) return new Response('', { status: 500, statusText: `wrong API host ${origin}` })
    const body = routes[pathname]
    if (typeof body === 'number') return new Response('', { status: body })
    if (body === undefined) return new Response('', { status: 500, statusText: `unexpected ${pathname}` })
    return Response.json(body)
  })
}

describe('docs sources', () => {
  it('lists the repositories that publish docs, with the state of their docs/ folder', async () => {
    stubGitHub({
      '/users/owner/repos': [
        apiRepo('tools'),
        apiRepo('no-docs'),
        apiRepo('empty'),
        apiRepo('old', { archived: true }),
        apiRepo('copy', { fork: true }),
        apiRepo('off', { disabled: true }),
        apiRepo('quiet', { description: null, default_branch: 'develop' }),
        apiRepo('kevindebenedetti.github.io'),
      ],
      '/repos/owner/tools/contents': [
        { name: 'docs', type: 'dir', sha: 'sha-tools' },
        { name: 'README.md', type: 'file', sha: 'x' },
      ],
      '/repos/owner/no-docs/contents': [{ name: 'docs', type: 'file', sha: 'a-file-named-docs' }],
      '/repos/owner/empty/contents': 404,
      '/repos/owner/quiet/contents': [{ name: 'docs', type: 'dir', sha: 'sha-quiet' }],
    })

    expect(await listDocsSources(github)).toEqual<DocsSource[]>([
      {
        slug: 'tools',
        repo: 'owner/tools',
        cloneUrl: 'https://example.com/owner/tools.git',
        description: 'About tools',
        branch: 'main',
        sha: 'sha-tools',
      },
      {
        slug: 'quiet',
        repo: 'owner/quiet',
        cloneUrl: 'https://example.com/owner/quiet.git',
        description: '',
        branch: 'develop',
        sha: 'sha-quiet',
      },
    ])
  })

  it('lists the repositories past the first page of 100', async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => apiRepo(`repo-${String(i).padStart(3, '0')}`))
    const listPages: string[] = []
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = new URL(String(input))
      if (url.pathname === '/users/owner/repos') {
        const page = url.searchParams.get('page') ?? ''
        listPages.push(page)
        return Response.json(page === '1' ? firstPage : page === '2' ? [apiRepo('last')] : [])
      }
      // Only the first repository of each page publishes docs; the others are empty.
      if (['/repos/owner/repo-000/contents', '/repos/owner/last/contents'].includes(url.pathname)) {
        return Response.json([{ name: 'docs', type: 'dir', sha: 'sha' }])
      }
      return new Response('', { status: 404 })
    })

    const sources = await listDocsSources(github)

    expect(sources.map((s) => s.slug)).toEqual(['repo-000', 'last'])
    expect(listPages).toEqual(['1', '2'])
  })

  it('fails when GitHub does not answer for a repository', async () => {
    stubGitHub({ '/users/owner/repos': [apiRepo('tools')], '/repos/owner/tools/contents': 503 })

    await expect(listDocsSources(github)).rejects.toThrow(/owner\/tools.*503/)
  })

  describe('when the rate limit is spent', () => {
    /** The repository list answers; the per-repo call hits the limit. */
    function stubRateLimited(status: number, headers: Record<string, string> = {}): void {
      const reset = Date.UTC(2026, 0, 1, 12, 30) / 1000
      vi.stubGlobal('fetch', async (input: string | URL) => {
        if (new URL(String(input)).pathname === '/users/owner/repos') return Response.json([apiRepo('tools')])
        return new Response('', {
          status,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset), ...headers },
        })
      })
    }

    it.each([403, 429])('says when it resets and to set GITHUB_TOKEN (%i)', async (status) => {
      vi.stubEnv('GITHUB_TOKEN', '')
      stubRateLimited(status)

      const error = listDocsSources(github)
      await expect(error).rejects.toThrow(/owner\/tools.*rate limit.*2026-01-01T12:30:00/)
      await expect(error).rejects.toThrow(/set GITHUB_TOKEN/)
    })

    it('does not suggest a token when one is already set', async () => {
      vi.stubEnv('GITHUB_TOKEN', 'test-token')
      stubRateLimited(403)

      const error = listDocsSources(github)
      await expect(error).rejects.toThrow(/rate limit/)
      await expect(error).rejects.not.toThrow(/set GITHUB_TOKEN/)
    })

    it('recognizes the secondary limit, a 403 with retry-after', async () => {
      vi.stubEnv('GITHUB_TOKEN', '')
      stubRateLimited(403, { 'x-ratelimit-remaining': '42', 'retry-after': '60' })

      await expect(listDocsSources(github)).rejects.toThrow(/rate limit spent.*set GITHUB_TOKEN/)
    })
  })
})

describe('sync state', () => {
  const source = (slug: string, sha: string, description = '', branch = 'main'): DocsSource => ({
    slug,
    repo: `owner/${slug}`,
    cloneUrl: '',
    description,
    branch,
    sha,
  })

  /** A current state entry with the given sha, description and branch (the repository does not matter here). */
  const synced = (sha: string, description = '', branch = 'main') => ({ repo: 'owner/x', branch, sha, description })

  it('keeps the repository, default branch, sha and description of each source, keyed by slug', () => {
    expect(syncStateOf([source('tools', 'abc', 'Tools'), source('notes', 'def', '', 'develop')])).toEqual({
      tools: { repo: 'owner/tools', branch: 'main', sha: 'abc', description: 'Tools' },
      notes: { repo: 'owner/notes', branch: 'develop', sha: 'def', description: '' },
    })
  })

  it('reports a changed default branch, so the edit links get rebuilt', () => {
    const deployed = { tools: { sha: '1', description: '', branch: 'master' } }
    const current = { tools: synced('1') }

    expect(describeChanges(deployed, current)).toEqual(['~ tools (default branch changed)'])
  })

  it('reads a deployed state that predates the default branch as up to date for it', () => {
    const deployed = { tools: { sha: '1', description: '' } }
    const current = { tools: synced('1') }

    expect(describeChanges(deployed, current)).toEqual([])
  })

  it('reads a deployed state that predates the repository as up to date for it', () => {
    const deployed = { tools: { sha: '1', description: '', branch: 'main' } }

    expect(describeChanges(deployed, { tools: synced('1') })).toEqual([])
  })

  it('reports new, removed and updated docs and a changed description', () => {
    const deployed = {
      gone: { sha: '1', description: '' },
      moved: { sha: '1', description: '' },
      renamed: { sha: '1', description: 'Old words' },
      same: { sha: '1', description: 'Same' },
    }
    const current = {
      added: synced('9'),
      moved: synced('2'),
      renamed: synced('1', 'New words'),
      same: synced('1', 'Same'),
    }

    expect(describeChanges(deployed, current)).toEqual([
      '+ added (new docs)',
      '- gone (docs removed)',
      '~ moved (docs updated)',
      '~ renamed (description updated)',
    ])
  })

  it('reports nothing for identical states', () => {
    const state = { x: synced('1'), y: synced('2') }

    expect(describeChanges(state, structuredClone(state))).toEqual([])
  })

  it('serializes a state sorted by slug, so the published file does not depend on listing order', () => {
    const serialized = serializeSyncState({ zeta: synced('2'), alpha: synced('1') })

    expect(Object.keys(JSON.parse(serialized))).toEqual(['alpha', 'zeta'])
    expect(serialized.indexOf('alpha')).toBeLessThan(serialized.indexOf('zeta'))
  })

  it('asks for a rebuild when the live site has no state yet', () => {
    expect(describeChanges(null, { x: synced('1') })).toEqual([
      'No sync-state.json on the live site (rebuild needed)',
    ])
  })
})

describe('recorded sync state', () => {
  const source = (slug: string, branch = 'main'): DocsSource => ({
    slug,
    repo: `owner/${slug}`,
    cloneUrl: '',
    description: `About ${slug}`,
    branch,
    sha: `sha-of-${slug}`,
  })

  it('reads back what a sync recorded: repository, default branch, sha and description', () => {
    const root = repo()

    writeSyncState(root, [source('tools'), source('notes', 'develop')])

    expect(readSyncState(root)).toEqual({
      notes: { repo: 'owner/notes', branch: 'develop', sha: 'sha-of-notes', description: 'About notes' },
      tools: { repo: 'owner/tools', branch: 'main', sha: 'sha-of-tools', description: 'About tools' },
    })
  })

  it('reads no synced docs when nothing was synced', () => {
    expect(readSyncState(repo())).toEqual({})
  })

  it('refuses a recorded state it cannot read, rather than build the site without its synced projects', () => {
    const root = repo({ 'public/sync-state.json': '{ not json' })

    expect(() => readSyncState(root)).toThrow(/public\/sync-state\.json.*bun run generate/)
  })

  it.each([
    ['null', 'null'],
    ['a list', '[]'],
    ['an entry that is not an object', JSON.stringify({ tools: 'main' })],
  ])('refuses a recorded state that is %s', (_, content) => {
    const root = repo({ 'public/sync-state.json': content })

    expect(() => readSyncState(root)).toThrow(/bun run generate/)
  })

  it('refuses a state recorded before the repository was, so a stale local file is re-synced', () => {
    const root = repo({ 'public/sync-state.json': JSON.stringify({ tools: { sha: '1', description: '', branch: 'main' } }) })

    expect(() => readSyncState(root)).toThrow(/tools.*bun run generate/)
  })
})
