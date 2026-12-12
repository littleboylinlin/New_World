import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { expect } from '@playwright/test'

const require = createRequire(import.meta.url)
const { ENDPOINT_CATALOG } = require('../../desktop/ai-bridge.cjs')
export const token = 'nw_ai_existing-test-client-12345'
const id = 'tauri-existing-test-client'
const permissions = { create: true, read: true, update: true, delete: true }

export async function seedLocalApi(root, port) {
  await writeFile(join(root, 'NewWorld-ai.json'), JSON.stringify({
    version: 1, enabled: true, port,
    clients: [{
      id, name: '旧版协作客户端', enabled: true,
      tokenHash: createHash('sha256').update(token).digest('hex'), tokenPrefix: token.slice(0, 14),
      permissions, scope: { mode: 'all', workIds: [] }, createdAt: 1735000000000, updatedAt: 1735000000000,
    }],
  }))
}

export async function verifyLocalApi(evaluate, click, root, port) {
  const base = `http://127.0.0.1:${port}/v1`
  let credential = token
  async function request(path, { method = 'GET', body, auth = credential, headers = {} } = {}) {
    const response = await fetch(base + path, {
      method, signal: AbortSignal.timeout(20_000),
      headers: { ...(auth ? { authorization: 'Bearer ' + auth } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: response.status, json: await response.json() }
  }
  const health = () => request('/health').then(({ status }) => status).catch(() => 0)
  await expect.poll(health).toBe(200)
  expect((await request('/health', { headers: { origin: 'https://example.invalid' } })).json.error.code).toBe('browser_origin_forbidden')
  expect((await request('/ideas', { auth: '' })).status).toBe(401)
  const capability = await request('/capabilities')
  expect(capability.json.data.client).toMatchObject({ id, permissions, scope: { mode: 'all' } })
  expect(capability.json.data.endpoints).toEqual(ENDPOINT_CATALOG)
  expect((await request('/history')).json.error.code).toBe('recovery_data_forbidden')
  expect((await request('/ideas?skipHistory=true')).json.error.code).toBe('history_protection_non_bypassable')

  const created = await request('/ideas', { method: 'POST', body: { text: '原生协作用例' } })
  expect(created.status).toBe(201)
  const idea = created.json.data.idea.id
  const item = '/ideas/' + idea
  const createConfirmation = async () => {
    const result = await request(item, { method: 'DELETE' })
    expect(result.status).toBe(202)
    return result.json.confirmationId
  }
  const confirm = async (selector) => {
    const button = 'dialog.ai-confirm-dialog[open] ' + selector
    await expect.poll(() => evaluate((selector) => !!document.querySelector(selector), button)).toBe(true)
    await click(button)
  }
  const first = await createConfirmation()
  const decision = '/confirmations/' + first
  expect((await request(decision + '/confirm', { method: 'POST' })).json.error.code).toBe('api_confirmation_forbidden')
  await expect.poll(() => evaluate(() => !!document.querySelector('dialog.ai-confirm-dialog[open] .ai-danger-btn'))).toBe(true)
  await evaluate(() => document.querySelector('dialog.ai-confirm-dialog[open] .ai-danger-btn').click())
  expect((await request(decision)).json.data.status).toBe('pending')
  await confirm('.button-quiet')
  await expect.poll(async () => (await request(decision)).json.data?.status).toBe('rejected')
  expect((await request('/ideas')).json.data.ideas.map(({ id }) => id)).toContain(idea)

  const second = await createConfirmation()
  expect(second).not.toBe(first)
  await confirm('.ai-danger-btn')
  await expect.poll(async () => (await request('/confirmations/' + second)).json.data?.status).toBe('completed')
  expect((await request('/ideas')).json.data.ideas.map(({ id }) => id)).not.toContain(idea)
  expect(await evaluate((id) => window.newWorldDesktop.sendAiConfirmDecision(id, true), second))
    .toMatchObject({ ok: false, status: 'completed' })

  const rotation = await evaluate((id) => window.newWorldDesktop.rotateAiToken(id), id)
  expect((await request('/capabilities')).status).toBe(401)
  credential = rotation.token
  expect((await request('/capabilities')).status).toBe(200)
  const audit = await evaluate(() => window.newWorldDesktop.listAiAudit(100))
  expect(audit).toEqual(expect.arrayContaining([
    expect.objectContaining({ clientId: id, outcome: 'pending_confirmation', confirmId: first }),
    expect.objectContaining({ clientId: id, outcome: 'rejected', confirmId: first }),
    expect.objectContaining({ clientId: id, outcome: 'confirmed', confirmId: second }),
  ]))
  const pendingIdea = await request('/ideas', { method: 'POST', body: { text: '待确认请求上限' } })
  const pendingPath = '/ideas/' + pendingIdea.json.data.idea.id
  for (let count = 0; count < 20; count += 1) {
    expect((await request(pendingPath, { method: 'DELETE' })).status).toBe(202)
  }
  expect(await request(pendingPath, { method: 'DELETE' }))
    .toMatchObject({ status: 429, json: { error: { code: 'too_many_pending_confirmations' } } })
  const stored = await readFile(join(root, 'NewWorld-ai.json'), 'utf8')
  expect(stored).not.toContain(token)
  expect(stored).not.toContain(credential)
  expect(await evaluate(() => window.newWorldDesktop.setAiEnabled(false))).toMatchObject({ enabled: false, bridge: { running: false } })
  await expect.poll(health).toBe(0)
}
