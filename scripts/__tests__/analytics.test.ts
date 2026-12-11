// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { analyticsHead } from '../analytics'

const env = {
  UMAMI_SCRIPT_URL: 'https://umami.example.com/script.js',
  UMAMI_WEBSITE_ID: '00000000-0000-0000-0000-000000000000',
}

describe('analytics tracker', () => {
  it('loads the Umami script of the repository variables, on the site only', () => {
    expect(analyticsHead(env)).toEqual([
      [
        'script',
        {
          defer: '',
          src: 'https://umami.example.com/script.js',
          'data-website-id': '00000000-0000-0000-0000-000000000000',
          'data-domains': 'kevindebenedetti.github.io',
        },
      ],
    ])
  })

  it('loads nothing when a variable is missing or empty', () => {
    expect(analyticsHead({})).toEqual([])
    expect(analyticsHead({ UMAMI_SCRIPT_URL: env.UMAMI_SCRIPT_URL })).toEqual([])
    expect(analyticsHead({ UMAMI_WEBSITE_ID: env.UMAMI_WEBSITE_ID })).toEqual([])
    expect(analyticsHead({ ...env, UMAMI_WEBSITE_ID: '' })).toEqual([])
  })
})
