/**
 * Copies the docs/ folder of every docs source into synced/<slug>/ and records
 * what it synced in the sync state, public/sync-state.json: site-navigation.ts
 * builds the synced projects from it, and it is served with the site for
 * check-docs-changes.ts.
 *
 * Run: bun scripts/sync-docs.ts
 */

import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listDocsSources, SYNC_STATE_PATH, writeSyncState, type DocsSource } from './docs-sources'
import { githubSettings } from './github'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/**
 * Puts the docs/ folder of `source` at `dest`, in one attempt. Throws when it
 * cannot: a PermanentCloneError when another attempt cannot help.
 */
export type CloneDocs = (source: DocsSource, dest: string) => void

/** A clone failure that another attempt cannot fix, such as a source without docs/. */
export class PermanentCloneError extends Error {}

export interface SyncOptions {
  /** Repository root: the docs go to `root`/synced/, the sync state to `root`/public/. */
  root: string
  /** The docs sources to sync, listed once the previous sync is dropped. */
  listSources: () => Promise<DocsSource[]>
  /** Makes the clone, given a temp folder of its own for its work files. */
  cloneIn: (workDir: string) => CloneDocs
  /** Wait between two attempts of a failed clone. */
  retryDelayMs?: number
}

const CLONE_ATTEMPTS = 3

/**
 * Syncs every docs source into `root`/synced/ and records the sync state, in
 * this order:
 *   1. drops the previous sync (synced/ and the sync state), so a sync that
 *      fails at any later step leaves nothing a build could deploy from;
 *   2. lists the docs sources;
 *   3. clones each one in a temp folder under the system temp folder, never
 *      inside the project (a clone writes .git/config and .git/hooks/, which
 *      some environments, an agent sandbox, refuse there), removed afterwards;
 *      a failed clone is retried, from an empty folder, unless it failed
 *      with a PermanentCloneError;
 *   4. records the sync state.
 *
 * Throws when a source still cannot be cloned, before recording anything: a
 * build that went on would deploy the site without that project. Nothing
 * under docs/ is touched: it holds content committed to this repository.
 * Returns the sources synced.
 */
export async function syncDocsSources({
  root,
  listSources,
  cloneIn,
  retryDelayMs = 1000,
}: SyncOptions): Promise<DocsSource[]> {
  rmSync(join(root, 'synced'), { recursive: true, force: true })
  mkdirSync(join(root, 'synced'), { recursive: true })
  rmSync(join(root, SYNC_STATE_PATH), { force: true })

  const sources = await listSources()

  const workDir = mkdtempSync(join(tmpdir(), 'docs-sync-'))
  const failed: string[] = []
  try {
    const clone = cloneIn(workDir)
    for (const source of sources) {
      console.log(`-> ${source.slug}`)
      const dest = join(root, 'synced', source.slug)
      try {
        await cloneWithRetry(() => clone(source, dest), dest, retryDelayMs)
        console.log(`✓ synced ${source.slug}`)
      } catch (err) {
        console.log(`  ✗ ${source.slug} failed: ${(err as Error).message}`)
        failed.push(`${source.slug} (${(err as Error).message})`)
      }
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }

  if (failed.length > 0) {
    throw new Error(`Could not sync ${failed.join(', ')}: stopping so the site is not deployed without them.`)
  }

  writeSyncState(root, sources)
  return sources
}

/**
 * Sparse shallow clones occasionally race on directory creation
 * (e.g. "Unable to create '.../.git/shallow.lock': No such file or
 * directory") — a transient filesystem hiccup, not a real failure.
 * Retries a few times, emptying `dest` before each attempt; a
 * PermanentCloneError is not retried.
 */
async function cloneWithRetry(attempt: () => void, dest: string, delayMs: number): Promise<void> {
  for (let n = 1; n <= CLONE_ATTEMPTS; n += 1) {
    rmSync(dest, { recursive: true, force: true })
    try {
      attempt()
      return
    } catch (err) {
      if (n === CLONE_ATTEMPTS || err instanceof PermanentCloneError) throw err
      console.log(`  ⚠ clone failed (attempt ${n}/${CLONE_ATTEMPTS}), retrying…`)
      await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }
}

function runGit(args: string[]): void {
  const { status } = spawnSync('git', args, { stdio: 'inherit' })
  if (status !== 0) {
    throw new Error(`git ${args.join(' ')} failed with exit code ${status}`)
  }
}

/** The real clone: a sparse, shallow git clone of the source's docs/ in `workDir`. */
export function cloneDocsWithGit(workDir: string): CloneDocs {
  return (source, dest) => {
    const cloneDir = join(workDir, source.slug)
    try {
      // --template= (empty): no sample hooks copied into .git/hooks/. The clone
      // is only read, and copying them fails where hooks cannot be written.
      runGit(['clone', '--template=', '--depth=1', '--filter=blob:none', '--sparse', source.cloneUrl, cloneDir])
      runGit(['-C', cloneDir, 'sparse-checkout', 'set', 'docs'])
      if (!existsSync(join(cloneDir, 'docs'))) {
        throw new PermanentCloneError(`no docs/ folder in the clone of ${source.repo}`)
      }
      cpSync(join(cloneDir, 'docs'), dest, { recursive: true })
    } finally {
      rmSync(cloneDir, { recursive: true, force: true })
    }
  }
}

async function main(): Promise<void> {
  const github = githubSettings()
  console.log(`Syncing docs for public repos owned by ${github.owner}`)
  const sources = await syncDocsSources({
    root: ROOT,
    listSources: () => listDocsSources(github),
    cloneIn: cloneDocsWithGit,
  })
  const slugs = sources.map((source) => source.slug).sort()
  console.log(`Synced ${slugs.length} repo(s): ${slugs.join(', ') || '(none)'}`)
}

// Run only as a script: importing this module must not start a sync.
if (import.meta.main) await main()
