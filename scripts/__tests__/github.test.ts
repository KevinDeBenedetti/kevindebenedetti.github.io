// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { githubSettings } from '../github'

describe('github settings', () => {
  it('reads the owner and API URL from the environment it is given, with their defaults', () => {
    expect(githubSettings({})).toEqual({ owner: 'KevinDeBenedetti', apiUrl: 'https://api.github.com' })
    expect(githubSettings({ GITHUB_OWNER: 'someone', GITHUB_API_URL: 'https://ghe.example.com/api/v3' })).toEqual({
      owner: 'someone',
      apiUrl: 'https://ghe.example.com/api/v3',
    })
  })
})
