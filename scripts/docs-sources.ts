/**
 * Docs sources: the repositories whose docs/ folder the hub publishes, the
 * state of that folder, and the sync state that records it. The sync
 * (sync-docs.ts) clones what this lists and records it here; the site
 * navigation (site-navigation.ts) reads the synced projects back from that
 * record; the scheduled poll (check-docs-changes.ts) compares what this lists
 * with what the live site was built from. All get the state from here, so
 * they cannot disagree on it.
 *
 * No dependency outside this folder: the poll runs it without `bun install`.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { apiError, fetchPublicRepos, githubHeaders, type GitHubSettings } from './github'
import { HUB_REPO_NAME } from './hub'

/** Repositories never synced: their docs are written in this repository. */
const EXCLUDED_REPOS = new Set([HUB_REPO_NAME])

export interface DocsSource {
  /** Repository name, used as synced/<slug>/ and as URL prefix. */
  slug: string
  /** `owner/name`. */
  repo: string
  cloneUrl: string
  description: string
  /** Default branch: what the sync clones, and what the edit links point at. */
  branch: string
  /** Git tree SHA of docs/ on the default branch: changes with any change under docs/, and only then. */
  sha: string
}

/** What a sync pulled in from one docs source. */
export interface SyncedSource {
  /** `owner/name`. */
  repo: string
  /** Default branch: what the edit links and the source card point at. */
  branch: string
  sha: string
  description: string
}

/**
 * What a sync pulled in, keyed by slug: recorded in public/sync-state.json,
 * where the site navigation reads the synced projects from, and published with
 * the site as /sync-state.json, so the poll can tell whether a rebuild is needed.
 */
export type SyncState = Record<string, SyncedSource>

/**
 * The state the live site was built from, as the poll fetches it. A site
 * deployed before a field was recorded lacks it.
 */
export type DeployedSyncState = Record<string, Pick<SyncedSource, 'sha' | 'description'> & Partial<SyncedSource>>

/** Where a sync records its state, relative to the repo root. */
export const SYNC_STATE_PATH = 'public/sync-state.json'

interface ContentEntry {
  name: string
  type: string
  sha: string
}

/** Public, active, non-fork repositories of `github.owner` that have a docs/ folder. */
export async function listDocsSources(github: GitHubSettings): Promise<DocsSource[]> {
  const repos = (await fetchPublicRepos(github)).filter((repo) => !EXCLUDED_REPOS.has(repo.name))
  const sources: DocsSource[] = []

  for (const repo of repos) {
    const response = await fetch(`${github.apiUrl}/repos/${repo.full_name}/contents`, { headers: githubHeaders() })

    // 404: empty repository, nothing to publish.
    if (response.status === 404) continue
    if (!response.ok) {
      throw apiError(response, repo.full_name)
    }

    const entries = (await response.json()) as ContentEntry[]
    const docs = entries.find((entry) => entry.name === 'docs' && entry.type === 'dir')
    if (!docs) continue

    sources.push({
      slug: repo.name,
      repo: repo.full_name,
      cloneUrl: repo.clone_url,
      description: repo.description ?? '',
      branch: repo.default_branch,
      sha: docs.sha,
    })
  }

  return sources
}

export function syncStateOf(sources: DocsSource[]): SyncState {
  return Object.fromEntries(
    sources.map(({ slug, repo, branch, sha, description }) => [slug, { repo, branch, sha, description }]),
  )
}

/** Records under `root` what a sync pulled in from `sources`. */
export function writeSyncState(root: string, sources: DocsSource[]): void {
  const path = join(root, SYNC_STATE_PATH)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, serializeSyncState(syncStateOf(sources)), 'utf-8')
}

/**
 * The state the last sync recorded under `root`; empty when nothing was synced.
 * Throws on a file it cannot read: a build that went on would publish the site
 * without the synced projects.
 */
export function readSyncState(root: string): SyncState {
  const path = join(root, SYNC_STATE_PATH)
  if (!existsSync(path)) return {}

  const unreadable = (why: string) =>
    new Error(`Cannot read ${SYNC_STATE_PATH} (${why}): run \`bun run generate\` to sync the docs again.`)

  let data: unknown
  try {
    data = JSON.parse(readFileSync(path, 'utf-8'))
  } catch {
    throw unreadable('not JSON')
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw unreadable('not an object')

  for (const [slug, entry] of Object.entries(data)) {
    const fields = entry as Record<string, unknown> | null
    for (const key of ['repo', 'branch', 'sha', 'description'] as const) {
      if (typeof fields?.[key] !== 'string') throw unreadable(`${slug} has no ${key}`)
    }
  }
  return data as SyncState
}

/** Stable serialization: sorted by slug, whatever the order sources came in. */
export function serializeSyncState(state: SyncState): string {
  const sorted = Object.fromEntries(Object.entries(state).sort(([a], [b]) => a.localeCompare(b)))
  return JSON.stringify(sorted, null, 2)
}

/**
 * One line per difference between the state the live site was built from
 * (`deployed`, null when the site has none) and the `current` one. Empty when
 * the site is up to date: any line means a rebuild is needed.
 */
export function describeChanges(deployed: DeployedSyncState | null, current: SyncState): string[] {
  if (!deployed) return ['No sync-state.json on the live site (rebuild needed)']

  const slugs = new Set([...Object.keys(deployed), ...Object.keys(current)])
  const changes: string[] = []

  for (const slug of [...slugs].sort()) {
    const before = deployed[slug]
    const after = current[slug]
    if (!before) changes.push(`+ ${slug} (new docs)`)
    else if (!after) changes.push(`- ${slug} (docs removed)`)
    else if (before.sha !== after.sha) changes.push(`~ ${slug} (docs updated)`)
    else if (before.description !== after.description) changes.push(`~ ${slug} (description updated)`)
    // The edit links and source cards point at the default branch.
    else if (before.branch !== undefined && before.branch !== after.branch) {
      changes.push(`~ ${slug} (default branch changed)`)
    }
  }

  return changes
}
