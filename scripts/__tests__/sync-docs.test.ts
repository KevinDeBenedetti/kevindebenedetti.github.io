// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readSyncState, type DocsSource } from '../docs-sources'
import { cloneDocsWithGit, PermanentCloneError, syncDocsSources, type CloneDocs } from '../sync-docs'

const roots: string[] = []

/** Creates a throwaway repo root holding `files` (path → content). */
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'sync-docs-'))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function source(slug: string, description = `About ${slug}`, branch = 'main'): DocsSource {
  return {
    slug,
    repo: `owner/${slug}`,
    cloneUrl: `https://example.com/owner/${slug}.git`,
    description,
    branch,
    sha: `sha-of-${slug}`,
  }
}

/** Makes a stand-in for the git clone: it writes one page, or fails as the test says. */
const inMemoryClone = (): CloneDocs => (docsSource, dest) => {
  if (docsSource.slug.startsWith('broken')) throw new Error('clone failed')
  mkdirSync(dest, { recursive: true })
  writeFileSync(join(dest, 'page.md'), `# ${docsSource.slug}\n`)
}

/** Syncs `sources` into `root` with the in-memory clone, unless the test passes another. */
function sync(root: string, sources: DocsSource[], cloneIn: (workDir: string) => CloneDocs = inMemoryClone) {
  return syncDocsSources({ root, listSources: async () => sources, cloneIn, retryDelayMs: 0 })
}

describe('sync', () => {
  it('copies the docs of each source and records what it synced', async () => {
    const root = repo({ 'public/robots.txt': '' })

    await sync(root, [source('tools'), source('alpha-kit', '', 'develop')])

    expect(readFileSync(join(root, 'synced/tools/page.md'), 'utf-8')).toBe('# tools\n')
    expect(readSyncState(root)).toEqual({
      'alpha-kit': { repo: 'owner/alpha-kit', branch: 'develop', sha: 'sha-of-alpha-kit', description: '' },
      tools: { repo: 'owner/tools', branch: 'main', sha: 'sha-of-tools', description: 'About tools' },
    })
    // The sync state is the only record: synced/ holds the docs and nothing else.
    expect(readdirSync(join(root, 'synced')).sort()).toEqual(['alpha-kit', 'tools'])
  })

  it('replaces the previous sync and leaves everything under docs/ alone', async () => {
    const root = repo({
      'docs/adr/0001-example.md': '# Decision\n',
      'docs/docs/index.md': '# Hub\n',
      'synced/old-project/page.md': '# Old\n',
      'public/sync-state.json': '{}',
      'public/robots.txt': '',
    })

    await sync(root, [source('tools')])

    expect(readdirSync(join(root, 'synced')), 'the old project is gone, the new one stays').toEqual(['tools'])
    expect(Object.keys(readSyncState(root))).toEqual(['tools'])
    expect(existsSync(join(root, 'docs/adr/0001-example.md'))).toBe(true)
    expect(existsSync(join(root, 'docs/docs/index.md'))).toBe(true)
    expect(existsSync(join(root, 'public/robots.txt'))).toBe(true)
  })

  it('drops the previous sync before listing the docs sources, so a failed listing leaves nothing to deploy', async () => {
    const root = repo({ 'synced/old-project/page.md': '# Old\n', 'public/sync-state.json': '{}' })
    const listSources = async (): Promise<DocsSource[]> => {
      throw new Error('GitHub API unreachable')
    }

    await expect(syncDocsSources({ root, listSources, cloneIn: inMemoryClone })).rejects.toThrow('GitHub API unreachable')
    expect(readdirSync(join(root, 'synced'))).toEqual([])
    expect(existsSync(join(root, 'public/sync-state.json'))).toBe(false)
  })

  it('retries a clone that fails, from an empty folder each time', async () => {
    const root = repo({})
    let attempts = 0
    const flaky = (): CloneDocs => (docsSource, dest) => {
      attempts += 1
      mkdirSync(dest, { recursive: true })
      writeFileSync(join(dest, `attempt-${attempts}.md`), '# Try\n')
      if (attempts === 1) throw new Error('shallow.lock race')
    }

    await sync(root, [source('tools')], flaky)

    expect(attempts).toBe(2)
    expect(readdirSync(join(root, 'synced/tools')), 'nothing left from the failed attempt').toEqual(['attempt-2.md'])
  })

  it('fails, naming the source, after three failed attempts, and records nothing', async () => {
    const root = repo({ 'public/robots.txt': '' })
    const attempts: string[] = []
    const failing = (): CloneDocs => (docsSource, dest) => {
      attempts.push(docsSource.slug)
      inMemoryClone()(docsSource, dest)
    }

    await expect(sync(root, [source('tools'), source('broken-one')], failing)).rejects.toThrow(/broken-one/)
    expect(attempts).toEqual(['tools', 'broken-one', 'broken-one', 'broken-one'])
    // Nothing a build could deploy from: the previous site stays online.
    expect(existsSync(join(root, 'public/sync-state.json'))).toBe(false)
  })

  it('does not retry a failure another attempt cannot fix, and says why the source failed', async () => {
    let attempts = 0
    const noDocs = (): CloneDocs => () => {
      attempts += 1
      throw new PermanentCloneError('no docs/ folder in the clone of owner/tools')
    }

    await expect(sync(repo({}), [source('tools')], noDocs)).rejects.toThrow(
      'Could not sync tools (no docs/ folder in the clone of owner/tools)',
    )
    expect(attempts).toBe(1)
  })

  it('clones in a temp folder under the system temp folder, removed afterwards, even when the sync fails', async () => {
    const [done, failing] = [repo({}), repo({})]
    // A system temp folder of this test's own, so no other process shares it.
    const systemTemp = repo({})
    vi.stubEnv('TMPDIR', systemTemp)
    const workDirs: string[] = []
    const recordWorkDir = (workDir: string): CloneDocs => {
      workDirs.push(workDir)
      return inMemoryClone()
    }

    await sync(done, [source('tools')], recordWorkDir)
    await expect(sync(failing, [source('broken-one')], recordWorkDir)).rejects.toThrow(/broken-one/)

    expect(workDirs.map((dir) => dirname(dir))).toEqual([systemTemp, systemTemp])
    expect(readdirSync(systemTemp), 'every temp folder is removed').toEqual([])
  })
})

describe('git clone of a docs source', () => {
  // Real git, isolated from the developer's global and system config
  // (signing, core.hooksPath, url rewrites).
  beforeEach(() => {
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  /** A local repository holding `files`, committed, to clone over file://. */
  function sourceRepo(files: Record<string, string>): string {
    const dir = repo(files)
    for (const args of [
      ['init', '--quiet', '--template=', '--initial-branch=main'],
      ['add', '.'],
      ['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'docs'],
    ]) {
      const { status, stderr } = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf-8' })
      if (status !== 0) throw new Error(`git ${args.join(' ')} failed: ${stderr}`)
    }
    return dir
  }

  /** Clones `src` as the docs source "tools" of a new root; returns that root. */
  function cloneInto(src: string): string {
    const root = repo({})
    cloneDocsWithGit(join(root, 'clones'))({ ...source('tools'), cloneUrl: `file://${src}` }, join(root, 'synced/tools'))
    return root
  }

  it('copies the docs/ folder of the default branch, and only it', () => {
    const src = sourceRepo({ 'docs/page.md': '# Page\n', 'docs/guides/setup.md': '# Setup\n', 'README.md': '# Readme\n' })

    const root = cloneInto(src)

    expect(readFileSync(join(root, 'synced/tools/page.md'), 'utf-8')).toBe('# Page\n')
    expect(readFileSync(join(root, 'synced/tools/guides/setup.md'), 'utf-8')).toBe('# Setup\n')
    expect(existsSync(join(root, 'synced/tools/README.md'))).toBe(false)
    expect(existsSync(join(root, 'clones/tools')), 'the temporary clone is removed').toBe(false)
  })

  it('syncs through the real clone under the system temp folder, never in the repository', async () => {
    const src = sourceRepo({ 'docs/page.md': '# Page\n' })
    const root = repo({})
    // A system temp folder of this test's own, so no other process shares it.
    const systemTemp = repo({})
    vi.stubEnv('TMPDIR', systemTemp)

    await sync(root, [{ ...source('tools'), cloneUrl: `file://${src}` }], cloneDocsWithGit)

    expect(readFileSync(join(root, 'synced/tools/page.md'), 'utf-8')).toBe('# Page\n')
    expect(readdirSync(root).sort(), 'nothing else written in the repository').toEqual(['public', 'synced'])
    expect(readdirSync(systemTemp), 'the temp folder is removed').toEqual([])
  })

  it('fails a source whose default branch has no docs/ folder', async () => {
    const src = sourceRepo({ 'README.md': '# Readme\n' })

    await expect(sync(repo({}), [{ ...source('tools'), cloneUrl: `file://${src}` }], cloneDocsWithGit)).rejects.toThrow(
      'Could not sync tools (no docs/ folder in the clone of owner/tools)',
    )
  })

  it("installs nothing from git's template directory", () => {
    // A template (a plain folder, not a repository) whose post-checkout hook
    // leaves a marker: the marker shows whether the clone got the template.
    const template = repo({ 'hooks/post-checkout': '#!/bin/sh\ntouch "$HOOK_MARKER"\n' })
    chmodSync(join(template, 'hooks/post-checkout'), 0o755)
    const marker = join(template, 'hook-ran')
    const src = sourceRepo({ 'docs/page.md': '# Page\n' })
    vi.stubEnv('GIT_TEMPLATE_DIR', template)
    vi.stubEnv('HOOK_MARKER', marker)

    const root = cloneInto(src)

    expect(existsSync(join(root, 'synced/tools/page.md'))).toBe(true)
    expect(existsSync(marker), 'a template hook ran in the clone').toBe(false)
  })
})
