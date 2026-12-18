import type { DefaultTheme } from 'vitepress'
import type { ProjectLink } from '../../scripts/site-navigation'

/** The default theme's config, plus what the hub's own components read from it. */
export interface HubThemeConfig extends DefaultTheme.Config {
  /** Every project's overview, from the site navigation: the footer's project row. */
  projectLinks: ProjectLink[]
}
