// @vitest-environment node
/**
 * prek.toml repeats two versions that Renovate pull requests change elsewhere:
 * oxlint (package.json; one PR moves both, see renovate.json) and the
 * github-workflows release (every .github/workflows/ file; its weekly
 * renovate/github-workflows PR moves those pins with the prek.toml rev).
 * These tests fail on a PR that moves one copy only, so the git hook and CI
 * run the same versions.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const read = (path: string) => readFileSync(join(ROOT, path), 'utf-8')

const prek = read('prek.toml')

// The github-workflows releases a workflow file pins: by tag (`@v1.2.3`), or
// by the release's commit with its tag in a comment (`@<sha> # v1.2.3`, what
// Renovate writes).
const GITHUB_WORKFLOWS_PIN = /KevinDeBenedetti\/github-workflows\/\S+@(?:[0-9a-f]{40}\s+#\s*)?(v[\d.]+)/g
const pinnedReleases = (workflow: string) => [...workflow.matchAll(GITHUB_WORKFLOWS_PIN)].map((m) => m[1])

describe('prek.toml version pins', () => {
  it('runs the oxlint version of package.json', () => {
    const range: string = JSON.parse(read('package.json')).devDependencies.oxlint
    const hookPin = prek.match(/"oxlint@([^"]+)"/)?.[1]

    expect(hookPin, 'oxlint@<version> in prek.toml additional_dependencies').toBe(range.replace(/^[\^~]/, ''))
  })

  it('runs the github-workflows release of the workflows', () => {
    const workflows = readdirSync(join(ROOT, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f))
    const workflowPins = new Set(workflows.flatMap((f) => pinnedReleases(read(`.github/workflows/${f}`))))
    const hookRev = prek.match(/repo = "https:\/\/github\.com\/KevinDeBenedetti\/github-workflows"\s*\n(?:#.*\n)*rev = "([^"]+)"/)?.[1]

    expect([...workflowPins], 'one github-workflows release across .github/workflows/').toHaveLength(1)
    expect(hookRev, 'rev of the github-workflows hooks in prek.toml').toBe([...workflowPins][0])
  })

  // github-workflows also tags each minor (`v0.58` beside `v0.58.0`).
  // Renovate's default semver-coerced versioning reads `v0.58` as 0.58.0 and
  // can pick it, a moving tag the workflows never pin.
  it('moves the github-workflows rev to full releases only', () => {
    const comment = prek.match(/^#\s*renovate:.*depName=KevinDeBenedetti\/github-workflows\b.*$/m)?.[0]

    expect(comment, '# renovate: comment above the github-workflows rev').toMatch(/\sversioning=semver(\s|$)/)
  })
})

// The release line a caret range accepts: the major, or `0.<minor>` below 1.0,
// where a minor is a breaking release.
const caretLine = (range: string) => {
  const [major, minor] = range.replace(/^\^/, '').split('.')
  return major === '0' ? `0.${minor}` : major
}

describe('package.json overrides', () => {
  it('hold esbuild on the release line vite accepts', () => {
    const override: string = JSON.parse(read('package.json')).overrides.esbuild
    const viteRange: string = JSON.parse(read('node_modules/vite/package.json')).dependencies.esbuild

    // esbuild 0.28 under vite 6 fails `vitepress build` ("Transforming
    // destructuring ... is not supported yet"): renovate.json caps it.
    expect(caretLine(override), `overrides.esbuild ${override} within vite's esbuild ${viteRange}`).toBe(caretLine(viteRange))
  })
})

describe('github-workflows pin', () => {
  it('names its release, by tag or by commit', () => {
    const uses = 'uses: KevinDeBenedetti/github-workflows/.github/workflows/ci-shell.yml'

    expect(pinnedReleases(`${uses}@v0.56.2`)).toEqual(['v0.56.2'])
    expect(pinnedReleases(`${uses}@8f5baf7126bd980d9b00c4ded1bdf022a3124647 # v0.58.0`)).toEqual(['v0.58.0'])
  })
})
