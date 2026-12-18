/**
 * The self-hosted Umami tracker, loaded on every page.
 *
 * The repository is public, so the Umami host and website ID are not in the
 * code: CI's Pages build reads them from the UMAMI_SCRIPT_URL and
 * UMAMI_WEBSITE_ID repository variables. Without both (a local build, a pull
 * request), the site has no tracker.
 */
import type { HeadConfig } from 'vitepress'
import { SITE_URL } from './hub'

// The tracker runs on the published site only, never on a local preview.
const SITE_DOMAIN = new URL(SITE_URL).host

export function analyticsHead(env: Record<string, string | undefined>): HeadConfig[] {
  const src = env.UMAMI_SCRIPT_URL
  const websiteId = env.UMAMI_WEBSITE_ID
  if (!src || !websiteId) return []

  return [['script', { defer: '', src, 'data-website-id': websiteId, 'data-domains': SITE_DOMAIN }]]
}
