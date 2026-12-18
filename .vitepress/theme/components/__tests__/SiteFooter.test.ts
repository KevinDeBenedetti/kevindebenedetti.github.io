import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { mount } from '@vue/test-utils'
import type { ProjectLink } from '../../../../scripts/site-navigation'
import SiteFooter from '../SiteFooter.vue'

// The project links come from the site navigation (covered by
// scripts/__tests__/site-navigation.test.ts); .vitepress/config.ts must pass
// them as themeConfig.projectLinks, which the typecheck enforces (HubThemeConfig).
const data = {
  theme: ref<{ projectLinks: ProjectLink[] }>({ projectLinks: [] }),
  frontmatter: ref<Record<string, unknown>>({ layout: 'home' }),
}

vi.mock('vitepress', () => ({ useData: () => data }))

const projectRow = (wrapper: ReturnType<typeof mount>) => wrapper.find('nav[aria-label="Projects"]')

describe('SiteFooter', () => {
  it('links every project of the theme data, in order, on the homepage', () => {
    data.theme.value = {
      projectLinks: [
        { text: 'First Project', link: '/first/' },
        { text: 'Tools', link: '/tools/' },
      ],
    }

    const links = projectRow(mount(SiteFooter)).findAll('a')

    expect(links.map((a) => [a.text(), a.attributes('href')])).toEqual([
      ['First Project', '/first/'],
      ['Tools', '/tools/'],
    ])
  })

  it('leaves out the project row when there is no project', () => {
    data.theme.value = { projectLinks: [] }

    const wrapper = mount(SiteFooter)

    expect(wrapper.find('footer').exists()).toBe(true)
    expect(projectRow(wrapper).exists()).toBe(false)
  })
})
