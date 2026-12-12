import { expect } from '@playwright/test'
import { fakeAiService, fakeText } from '../helpers/fake-ai.mjs'

export async function desktopProviderFlow(evaluate, { supportsIncomingApi }) {
  const fake = await fakeAiService()
  try {
    const result = await evaluate(async (url) => {
      const desktop = window.newWorldDesktop
      const bridge = desktop.aiProvider
      const config = { name: 'Loopback', baseUrl: url + '/cors/v1', protocol: 'openai-chat', auth: { kind: 'none' }, model: 'example' }
      const saved = await bridge.call('saveProfile', { config })
      if (!saved.ok) return saved
      const test = await bridge.call('testConnection', { profileId: saved.data.id })
      const hang = await bridge.call('saveProfile', { config: { ...config, baseUrl: url + '/hang/v1' } })
      if (!hang.ok) return hang
      const id = crypto.randomUUID()
      await bridge.start(id, {
        feature: 'ask', profileId: hang.data.id, messages: [{ role: 'user', text: 'stream text' }],
      })
      const delta = await bridge.next(id)
      bridge.cancel(id)
      const stopped = await bridge.next(id)
      const summaryProfile = await bridge.call('resolveProfile', { feature: 'bookSummary', profileId: saved.data.id })
      return { saved, test, delta, stopped, summaryProfile, v1: await desktop.getAiState?.() ?? null }
    }, fake.url)
    expect(result.saved?.data?.rememberCredentials).toBe(true)
    expect(result.test).toEqual({ ok: true, httpStatus: 200 })
    expect(result.delta).toEqual({ type: 'delta', text: fakeText })
    expect(result.stopped).toEqual({ type: 'cancelled' })
    expect(result.summaryProfile?.data).toMatchObject({ id: result.saved.data.id, revision: expect.any(String) })
    if (supportsIncomingApi) expect(result.v1?.enabled).toBe(false)
    else expect(result.v1).toBeNull()
    expect(await evaluate(() => window.newWorldDesktop.aiProvider.call('getAiState'))).toMatchObject({ ok: false })
    await expect.poll(() => fake.requests.at(-1)?.closed).toBe(true)
  } finally {
    await fake.close()
  }
}
