---
title: Architecture
---

# Architecture

This page describes how the documentation hub is built and deployed — from raw source repositories to the published GitHub Pages site.

## Pipeline overview

```
GitHub repos (public)
        │
        │  GitHub API + sparse-clone
        ▼
  scripts/sync-docs.ts
        │  writes synced/<project>/**
        │  writes public/sync-state.json
        ▼
  scripts/generate-config.ts
        │  writes docs/index.md
        │  writes docs/projects/index.md
        │  writes synced/<project>/index.md  (if missing)
        ▼
  vitepress build
        │  .vitepress/config.ts builds nav, sidebar and edit links
        │  emits .vitepress/dist/
        ▼
  GitHub Pages
```

## Sync step

**Entry point:** `scripts/sync-docs.ts`

One function, `syncDocsSources`, runs these steps in this order; `main()` only gives it the repository root, the docs source listing and the git clone. Its tests (`scripts/__tests__/sync-docs.test.ts`) run it with an in-memory clone and with the real git clone over `file://` repositories.

1. Drops the previous sync: empties `synced/` and removes `public/sync-state.json`, so a sync that fails at any later step leaves nothing a build could deploy from. Nothing under `docs/` is touched: it holds content committed directly to this repository.
2. Asks `scripts/docs-sources.ts` for the **docs sources**: the public repositories that are not archived, disabled, or forks and have a root `docs/` folder, each with the git tree SHA of that folder (read through the GitHub REST API). This repository itself is skipped.
3. For each source, performs a `git clone --template= --depth=1 --filter=blob:none --sparse` (the empty template copies no sample hooks into the throwaway clone), checks out only the `docs/` directory, and copies it to `synced/<repo-name>/`. A clone that fails is tried again, up to three attempts, from an empty `synced/<repo-name>/` each time; a source whose default branch has no `docs/` folder is not, since another attempt cannot fix it. The clones are made in a fresh folder under the system temp folder, never inside this repository (a clone writes `.git/config` and `.git/hooks/`, which some environments, an agent sandbox, refuse inside a project), and that folder is removed afterwards, also when the sync fails.
4. Stops with an error if a source still cannot be cloned, before writing the sync state: the build fails and the previous site stays online, instead of a deploy without that project.
5. Writes the sync state, `public/sync-state.json`: for each synced project, its `owner/name` repository, its default branch (which the source card and edit links point at), the git tree SHA of its `docs/` and its description (see [Configuration](./configuration.md#public-sync-state-json)). The site navigation builds the synced projects from it, and it ships with the site at `/sync-state.json`, which lets the scheduled poll know what the live site was built from.

The scheduled poll gets the current state from the same `scripts/docs-sources.ts` listing, so the sync and the poll cannot disagree on what a repository's state is.

## Generate step

**Entry point:** `scripts/generate-config.ts`

Both this step and `.vitepress/config.ts` get their data from one module, `scripts/site-navigation.ts`. It reads the synced projects from the sync state (`public/sync-state.json`, read and checked by `scripts/docs-sources.ts`) and discovers locally managed projects from `docs/` subdirectories whose `index.md` frontmatter has a `repo:` field (see [Configuration](./configuration.md#local-project-metadata)). It writes nothing itself; its rules are covered by `scripts/__tests__/site-navigation.test.ts`.

### Site navigation

`buildSiteNavigation(root)` returns:

| Value      | Purpose                                                              |
| ---------- | -------------------------------------------------------------------- |
| `projects` | Synced and local projects, sorted by `order` then slug               |
| `nav`      | Top navigation bar items (Home, About)                               |
| `projectLinks` | One link per project, in project order: the footer's project row (`themeConfig.projectLinks`) |
| `sidebar`  | Per-project sidebar trees, built by walking the Markdown files       |
| `pages`    | The pages to write: missing project index pages, the homepage and the Projects page |

`editLinkPattern(projects)` returns the function behind "Edit this page": a synced project's page links to its file in the source repository, any other page to its file in this repository.

`.vitepress/config.ts` calls both when VitePress loads, so nav, sidebar and edit links are never written to disk. The generate step writes `pages`.

Sidebar items are built recursively: files and directories at the same level with matching names are merged into a collapsible group (e.g. `kubernetes.md` + `kubernetes/` → one entry with nested children).

`docs/index.md` and `docs/projects/index.md` are written on every `bun run dev` and `bun run build`, and are not committed (`.gitignore`). In a fresh checkout, `bun scripts/generate-config.ts` writes them offline (local projects only, until a sync has run); `bun run generate` syncs first.

### `docs/index.md`

The VitePress home page, generated with a `layout: home` frontmatter block, a hero section, and a feature card for every project, synced or local.

### `docs/projects/index.md`

The Projects page, generated as a table with one row per project (title, description, links to its docs and repository), in the same order as the homepage cards.

### `synced/<project>/index.md`

Created **only** if the source repository does not already ship its own `index.md`. The auto-generated stub includes a source card (repository and `docs/` folder on GitHub) and an auto-linked table of contents.

## Theme

Custom VitePress theme lives in `.vitepress/theme/`:

| File | Role |
|------|------|
| `index.ts` | Theme entry point — loads the global CSS, registers the components globally and installs the page transitions on the router |
| `Layout.vue` | Default layout with the `home-hero-image` and `layout-bottom` slots filled, plus the appearance-toggle wipe |
| `theme-config.ts` | Type of the theme config: the default theme's, plus the `projectLinks` the footer reads |
| `page-transition.ts` | View Transitions on client-side navigation (progressive, reduced-motion aware) |
| `custom.css` | Design tokens (`--c-*`, light/dark), VitePress variable mapping, component styles |
| `components/HomeAvatar.vue` | Avatar image shown in the hero section |
| `components/AboutProfile.vue` | Profile rendered by the About page |
| `components/ProjectLinks.vue` | Docs and GitHub links in the Projects table |
| `components/ScrollTop.vue` | Floating scroll-to-top button |
| `components/SiteFooter.vue` | Footer of the pages that are not docs pages: a link to each project (`projectLinks`, from the site navigation) and the GitHub profile |

### Motion

Motion is used to orient, never to decorate, and it must cost nothing once a page has settled:

- Only `opacity` and `transform` (plus colors) are animated — never layout properties, and never with `backdrop-filter`.
- Entrances (hero, feature cards, mobile menu) are one-shot CSS keyframes sharing the `--motion-ease-out` token.
- Navigation and the appearance toggle use the [View Transitions API](https://developer.chrome.com/docs/web-platform/view-transitions/): one snapshot pair animated on the compositor. Browsers without the API get the previous instant behaviour.
- `prefers-reduced-motion: reduce` disables all of it, in CSS and in the scripts.

## CI/CD

Defined in `.github/workflows/ci-cd.yml`, built on the shared workflows of [github-workflows](https://github.com/KevinDeBenedetti/github-workflows), pinned to a release:

- **On pull requests:** runs `actionlint`, the prek hooks, `bun run lint`, `typecheck`, `test`, and `build`, plus a dependency audit and a secret scan (no Pages deploy).
- **On push to `main`:** same build checks, then deploys `.vitepress/dist/` to GitHub Pages via the `actions/deploy-pages` action and runs release-please. The Pages build and deploy jobs are defined in `ci-cd.yml` itself, not in a shared workflow.

::: warning Pages source must be GitHub Actions
In **Settings → Pages → Build and deployment**, the source must be **GitHub Actions**. With **Deploy from a branch**, GitHub also runs its own *pages build and deployment* on every push: it publishes a Jekyll render of the raw repository, which replaces the site until the VitePress deploy lands — and stays online if that deploy fails.
:::

### Analytics

The site loads a self-hosted [Umami](https://docs.umami.is/docs) tracker on every page (`scripts/analytics.ts`). Its script URL and website ID are not in the repository: the Pages build reads them from the `UMAMI_SCRIPT_URL` and `UMAMI_WEBSITE_ID` repository variables (`gh variable set UMAMI_SCRIPT_URL --repo KevinDeBenedetti/kevindebenedetti.github.io`, which reads the value from standard input). Without both, as in a local build or the pull request build, the site has no tracker. `data-domains` limits it to `kevindebenedetti.github.io`, so a local preview counts no visit.

### Releases

[release-please](https://github.com/googleapis/release-please) (config in `.github/release/`) keeps a release PR open with the next version and its `CHANGELOG.md` entries. Merging it tags `vX.Y.Z` and publishes a GitHub Release. Only commits that land in the changelog (`feat`, `fix`, `perf`, `revert`) open a release PR; `chore`, `docs`, `ci`, and `deps` commits ship with the next one.

release-please runs on `GITHUB_TOKEN` only, so the release PR, its commits, and the tags are authored by `github-actions[bot]`. GitHub does not start CI on a PR opened with that token: click **Approve workflows to run** on the release PR to get its checks.

### Dependency updates

[Renovate](https://docs.renovatebot.com/) runs from the [scheduled workflow](https://github.com/KevinDeBenedetti/renovate-config/blob/main/.github/workflows/renovate.yml) of `KevinDeBenedetti/renovate-config`, every four hours from 01:17 UTC, for the repositories its [`global.json`](https://github.com/KevinDeBenedetti/renovate-config/blob/main/global.json) lists. `renovate.json` extends the shared preset [`KevinDeBenedetti/renovate-config`](https://github.com/KevinDeBenedetti/renovate-config): `config:best-practices`, pull requests on Monday before 6am Paris time only, a 3-day release age, and the `prek.toml` hook revs. Non-major updates share one weekly pull request (branch `renovate/all-non-major`) that Renovate automerges once its checks pass, so they reach `main` without a review; a group of the repository's own, such as oxlint below, keeps its own pull request, automerged too when non-major. Majors share one weekly pull request of their own (branch `renovate/major-all`), never automerged: they wait for a review. On top of it, `renovate.json` keeps this repository's own rules:

| Rule                       | Why                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| oxlint manager and group   | oxlint is pinned in `package.json` and in the prek hook: one pull request moves both        |
| bun `rangeStrategy: bump`  | A `package.json` range left at its old floor would make the prek oxlint pin differ          |
| `typescript` below 7       | vue-tsc still needs the `typescript/lib/tsc` subpath that TypeScript 7 dropped              |
| No majors for `overrides`  | They hold transitive dependencies at a patched floor of the major their parents accept     |
| `esbuild` below 0.26       | vite 6 requires `esbuild ^0.25`, and Renovate counts a 0.x minor (0.25 → 0.28) as a minor  |

Renovate moves the github-workflows pins, with the `prek.toml` rev, in a weekly pull request of their own (branch `renovate/github-workflows`), never automerged: the preset exempts `KevinDeBenedetti/github-workflows` from the 3-day release age, and a release before 1.0.0 can still break a caller, so it is merged by hand. Ticking it on the Dependency Dashboard opens it sooner. The `prek.toml` comment asks for strict `semver`, so the rev moves to a full release (`v0.58.0`), never to the floating minor tag (`v0.58`). `scripts/__tests__/version-pins.test.ts` fails when the workflows or `prek.toml` pin different releases, when the prek oxlint pin differs from `package.json`, or when the `esbuild` override leaves the release line vite's own `esbuild` range accepts. The `renovate-config-validator` prek hook checks `renovate.json` before a commit and in CI.

::: warning App token
Renovate uses the release GitHub App's token: the App must stay installed on this repository, with **Contents**, **Issues**, **Pull requests**, **Workflows** and **Commit statuses** set to *Read and write*, and **Dependabot alerts** set to *Read-only* for Renovate's security pull requests. The token is requested for every repository of `global.json` at once, a manual run for one of them included: the App must be installed on each of them with these permissions, or the token is refused and Renovate runs for none of them. A manual run starts from renovate-config's [Renovate workflow](https://github.com/KevinDeBenedetti/renovate-config/actions/workflows/renovate.yml), with `repository` set to `kevindebenedetti.github.io`: `gh workflow run renovate.yml --repo KevinDeBenedetti/renovate-config -f repository=kevindebenedetti.github.io`. It is a dry run by default.
:::

### Link checks

Source repositories check their links: their docs CI ([github-workflows](https://github.com/KevinDeBenedetti/github-workflows)' `cd-docs.yml`, or `ci-shell.yml` with `run-docs-external-link-check`) runs lychee on the pages a push changes, `github.com` links included, so a link that is already dead when written fails right after the push. An external link that rots later is not re-checked: nothing crawls the live site.

Internal links are checked by every hub build: `vitepress build` fails on a link to a page that does not exist, on a local page or a synced one (`ignoreDeadLinks: 'localhostLinks'` only skips `http://localhost` examples). A page renamed in a source repository therefore fails the next hub build, and the live site stays on the previous deploy until the link is fixed in that repository.

### Picking up changes in docs sources

Source repositories do not notify the hub. Instead, `.github/workflows/docs-poll.yml` runs every 12 hours (and on demand via **Run workflow**):

1. `scripts/check-docs-changes.ts` lists the docs sources (`scripts/docs-sources.ts`) and compares their state with the live `/sync-state.json`.
2. If anything differs — updated docs, a new or removed project, a changed description or default branch — it triggers `ci-cd.yml` with `workflow_dispatch`, which re-syncs and redeploys.

The comparison, the reading of the live state and the `changed=true|false` line the workflow compares against are covered by `scripts/__tests__/check-docs-changes.test.ts`. The script reads `GITHUB_OWNER`, `GITHUB_API_URL` and `SITE_URL` when it runs, never when a module is imported (see [Configuration](./configuration.md)).

Only public data is read and `GITHUB_TOKEN` is allowed to trigger `workflow_dispatch`, so no GitHub App or secret is needed. Upstream changes show up within 12 hours; run **CI/CD** manually to publish sooner.

GitHub disables scheduled workflows in public repositories after 60 days without activity. If the poll stops running, re-enable it from the Actions tab.

Synced content (`synced/`) is **gitignored** — it is rebuilt from source on every CI run, never committed. The `docs/docs/` directory and `public/` are committed directly to this repository.

## Adding a new project

A repository is automatically included when it:

1. Is public and owned by `@KevinDeBenedetti`.
2. Contains a `docs/` directory at the repository root.

No configuration change is required in this hub: the next scheduled poll (within 12 hours) picks it up. The display title comes from the repository name and the card description from its GitHub description.

It also gets a row in the [Projects](../projects/index.md) table, which is generated with the homepage.
