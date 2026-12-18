/**
 * The hub's own identity: who owns it, the repository it is built from, its
 * default branch and the URL it is published at. Every module that needs one of
 * these imports it from here, so a rename is one edit.
 *
 * Plain values, no imports: the scripts, the VitePress config and the theme
 * components (in the browser) all read this module.
 */

/** GitHub account that owns the hub and the published repositories. */
export const HUB_OWNER = 'KevinDeBenedetti'

/** This repository's name: never synced as a docs source, its own pages are local. */
export const HUB_REPO_NAME = 'kevindebenedetti.github.io'

/** `owner/name` of this repository. */
export const HUB_REPO = `${HUB_OWNER}/${HUB_REPO_NAME}`

/** This repository's default branch: the edit links of its own pages point at it. */
export const HUB_BRANCH = 'main'

/**
 * Where the hub is published. Stated on its own, not derived: it is the
 * repository name only because this is a GitHub Pages user site
 * (`<owner>.github.io`); renamed, the repository would publish at
 * `https://<owner>.github.io/<name>/` instead.
 */
export const SITE_URL = 'https://kevindebenedetti.github.io'

/** The owner's GitHub profile. */
export const OWNER_PROFILE_URL = `https://github.com/${HUB_OWNER}`
