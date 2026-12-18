/**
 * Compares the docs/ folder of every published repository with the state the
 * live site was built from (/sync-state.json, written by sync-docs.ts).
 * Prints the differences and sets `changed=true|false` in $GITHUB_OUTPUT.
 *
 * Only reads public data: GITHUB_TOKEN is optional and just raises rate limits.
 *
 * Run: bun scripts/check-docs-changes.ts
 */
import { appendFileSync } from 'node:fs'
import { describeChanges, listDocsSources, syncStateOf, type DeployedSyncState, type DocsSource } from './docs-sources'
import { githubSettings, type GitHubSettings } from './github'
import { SITE_URL } from './hub'

/** Whether the live site needs a rebuild, and why, as the poll prints it. */
export interface PollResult {
  changed: boolean
  report: string
}

/** Compares the current docs `sources` with the state the live site was built from (null: none). */
export function compareWithLiveSite(sources: DocsSource[], deployed: DeployedSyncState | null): PollResult {
  const changes = describeChanges(deployed, syncStateOf(sources))
  return {
    changed: changes.length > 0,
    report: changes.length > 0 ? changes.join('\n') : 'Docs are up to date.',
  }
}

/** The step output docs-poll.yml reads (`steps.check.outputs.changed`). */
export function githubOutput({ changed }: PollResult): string {
  return `changed=${changed}\n`
}

/** The sync state the site at `siteUrl` was built from; null when it has none. */
export async function fetchDeployedState(siteUrl: string): Promise<DeployedSyncState | null> {
  const response = await fetch(`${siteUrl}/sync-state.json`, { cache: 'no-store' })
  if (response.status === 404) return null
  if (!response.ok) {
    throw new Error(`Failed to fetch deployed sync state: ${response.status} ${response.statusText}`)
  }
  return (await response.json()) as DeployedSyncState
}

export interface PollSettings {
  github: GitHubSettings
  /** The live site, whose /sync-state.json records what it was built from. */
  siteUrl: string
  /** The step output file ($GITHUB_OUTPUT) to append `changed=` to; none outside a workflow. */
  outputFile?: string
}

/** The settings from `env` (GITHUB_OWNER, GITHUB_API_URL, SITE_URL, GITHUB_OUTPUT), with their defaults. */
export function pollSettings(env: Record<string, string | undefined> = process.env): PollSettings {
  return {
    github: githubSettings(env),
    siteUrl: env.SITE_URL ?? SITE_URL,
    outputFile: env.GITHUB_OUTPUT || undefined,
  }
}

/** Compares the docs sources with the live site, prints why, and writes the step output. */
export async function checkDocs({ github, siteUrl, outputFile }: PollSettings): Promise<PollResult> {
  const [sources, deployed] = await Promise.all([listDocsSources(github), fetchDeployedState(siteUrl)])

  const result = compareWithLiveSite(sources, deployed)
  console.log(result.report)
  if (outputFile) appendFileSync(outputFile, githubOutput(result))
  return result
}

// Run only as a script: importing this module must not call GitHub.
if (import.meta.main) await checkDocs(pollSettings())
