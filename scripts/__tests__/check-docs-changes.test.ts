// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkDocs, compareWithLiveSite, fetchDeployedState, githubOutput, pollSettings } from '../check-docs-changes'
import type { DocsSource } from '../docs-sources'

const dirs: string[] = []

afterEach(() => {
  vi.unstubAllGlobals()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function source(slug: string, sha = `sha-of-${slug}`, branch = 'main'): DocsSource {
  return { slug, repo: `owner/${slug}`, cloneUrl: '', description: `About ${slug}`, branch, sha }
}

/** What the live site records for `source`, as a sync of it would have. */
function deployedOf(...sources: DocsSource[]) {
  return Object.fromEntries(
    sources.map(({ slug, repo, branch, sha, description }) => [slug, { repo, branch, sha, description }]),
  )
}

describe('rebuild decision', () => {
  it('asks for a rebuild when the live site has no sync state', () => {
    expect(compareWithLiveSite([source('tools')], null)).toEqual({
      changed: true,
      report: 'No sync-state.json on the live site (rebuild needed)',
    })
  })

  it('reports the docs as up to date when nothing changed', () => {
    expect(compareWithLiveSite([source('tools')], deployedOf(source('tools')))).toEqual({
      changed: false,
      report: 'Docs are up to date.',
    })
  })

  it('asks for a rebuild when a docs folder changed', () => {
    expect(compareWithLiveSite([source('tools', 'new')], deployedOf(source('tools', 'old')))).toEqual({
      changed: true,
      report: '~ tools (docs updated)',
    })
  })

  it('asks for a rebuild when a default branch changed', () => {
    const deployed = deployedOf(source('tools', 'same', 'master'))

    expect(compareWithLiveSite([source('tools', 'same', 'main')], deployed)).toEqual({
      changed: true,
      report: '~ tools (default branch changed)',
    })
  })

  it('lists every difference, one per line', () => {
    const deployed = deployedOf(source('gone'), source('tools', 'old'))

    expect(compareWithLiveSite([source('added'), source('tools', 'new')], deployed).report).toBe(
      '+ added (new docs)\n- gone (docs removed)\n~ tools (docs updated)',
    )
  })
})

describe('step output', () => {
  // docs-poll.yml runs CI/CD when `steps.check.outputs.changed == 'true'`.
  it('writes the line the workflow compares against', () => {
    expect(githubOutput({ changed: true, report: '' })).toBe('changed=true\n')
    expect(githubOutput({ changed: false, report: '' })).toBe('changed=false\n')
  })
})

describe('deployed state', () => {
  function stubSite(response: Response): string[] {
    const requested: string[] = []
    vi.stubGlobal('fetch', async (input: string | URL) => {
      requested.push(String(input))
      return response
    })
    return requested
  }

  it('reads /sync-state.json from the given site', async () => {
    const requested = stubSite(Response.json({ tools: { sha: '1', description: '' } }))

    expect(await fetchDeployedState('https://site.example.com')).toEqual({ tools: { sha: '1', description: '' } })
    expect(requested).toEqual(['https://site.example.com/sync-state.json'])
  })

  it('reads a site without a sync state as none', async () => {
    stubSite(new Response('', { status: 404 }))

    expect(await fetchDeployedState('https://site.example.com')).toBeNull()
  })

  it('fails on any other error, rather than rebuild or skip on a guess', async () => {
    stubSite(new Response('', { status: 503, statusText: 'Service Unavailable' }))

    await expect(fetchDeployedState('https://site.example.com')).rejects.toThrow(/503 Service Unavailable/)
  })
})

describe('docs check, end to end', () => {
  const github = { owner: 'owner', apiUrl: 'https://api.example.com' }
  const siteUrl = 'https://site.example.com'

  /** GitHub with one docs source, `tools`, whose docs/ is at `sha`; the live site built from `deployed`. */
  function stubWorld(sha: string, deployed: unknown): void {
    const routes: Record<string, unknown> = {
      'https://api.example.com/users/owner/repos': [
        {
          name: 'tools',
          full_name: 'owner/tools',
          clone_url: 'https://example.com/owner/tools.git',
          description: 'About tools',
          default_branch: 'main',
          archived: false,
          disabled: false,
          fork: false,
        },
      ],
      'https://api.example.com/repos/owner/tools/contents': [{ name: 'docs', type: 'dir', sha }],
      'https://site.example.com/sync-state.json': deployed,
    }
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = new URL(String(input))
      const body = routes[`${url.origin}${url.pathname}`]
      return body === undefined ? new Response('', { status: 500 }) : Response.json(body)
    })
  }

  function outputFile(): string {
    const dir = mkdtempSync(join(tmpdir(), 'check-docs-'))
    dirs.push(dir)
    return join(dir, 'github-output')
  }

  const deployed = { tools: { repo: 'owner/tools', branch: 'main', sha: 'abc', description: 'About tools' } }

  it('writes changed=false to the step output when the live site is up to date', async () => {
    stubWorld('abc', deployed)
    const file = outputFile()

    await checkDocs({ github, siteUrl, outputFile: file })

    expect(readFileSync(file, 'utf-8')).toBe('changed=false\n')
  })

  it('writes changed=true to the step output when a docs folder changed', async () => {
    stubWorld('def', deployed)
    const file = outputFile()

    expect((await checkDocs({ github, siteUrl, outputFile: file })).report).toBe('~ tools (docs updated)')
    expect(readFileSync(file, 'utf-8')).toBe('changed=true\n')
  })

  it('reads its settings from the environment it is given, with the live site as default', () => {
    expect(pollSettings({})).toEqual({
      github: { owner: 'KevinDeBenedetti', apiUrl: 'https://api.github.com' },
      siteUrl: 'https://kevindebenedetti.github.io',
      outputFile: undefined,
    })
    expect(pollSettings({ SITE_URL: 'https://site.example.com', GITHUB_OUTPUT: '/out' })).toMatchObject({
      siteUrl: 'https://site.example.com',
      outputFile: '/out',
    })
  })
})
