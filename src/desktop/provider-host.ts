import { Channel, invoke } from '@tauri-apps/api/core'
import { fetch as nativeFetch } from '@tauri-apps/plugin-http'
import { createProviderClient } from '../../shared/ai-provider/client.mjs'
import { parseBaseUrl } from '../../shared/ai-provider/config.mjs'
import { failureResult, ProviderFailure } from '../../shared/ai-provider/errors.mjs'
import { createProviderService, credentialInfo } from '../../shared/ai-provider/service.mjs'
import type { ProviderStore, StoredProfile, StoredState, Vault } from '../../shared/ai-provider/service.mjs'
import type { Credentials, GenerateRequest, ProviderMethods, RunEvent, SaveProfileInput } from '../../shared/ai-provider/types.mjs'
import { call } from './tauri'

type Entry = { hasApiKey: boolean; savedSecretRefs: string[]; encrypted: string }
type Selection = (state: StoredState<Entry>) => StoredProfile<Entry> | undefined

const client = createProviderClient({ fetch: (input, init) => nativeFetch(input, { ...init, maxRedirections: 0 }) })
const noCredentials = { hasApiKey: false, savedSecretRefs: [] }
let pending: Promise<unknown> = Promise.resolve()

function store(select: Selection, replacement?: SaveProfileInput): ProviderStore<Entry> {
  function access<T>(write: boolean, work: (state: StoredState<Entry>, vault: Vault<Entry>) => T) {
    const task = pending.then(async () => {
      const state = await call<StoredState<Entry>>('providerLoad')
      const profile = select(state)
      let credentials: Credentials = {}
      let failure = false
      if (profile?.credentialEntry) {
        try { credentials = await call<Credentials>('providerOpenSecret', profile.credentialEntry.encrypted) }
        catch {
          const patch = replacement?.credentials
          const entry = profile.credentialEntry
          failure = (!patch || (entry.hasApiKey && patch.apiKey === undefined)
            || entry.savedSecretRefs.some((ref) => !Object.hasOwn(patch.headerSecrets ?? {}, ref)))
        }
      }
      const writes = new Map<StoredProfile<Entry>, Credentials>()
      const result = work(state, {
        read(profile) {
          if (profile.credentialEntry) {
            if (failure) throw new ProviderFailure('keychain_unavailable')
            return credentials
          }
          return {}
        },
        info(profile) {
          const { hasApiKey, savedSecretRefs } = profile.credentialEntry ?? noCredentials
          return { hasApiKey, savedSecretRefs }
        },
        write(profile, credentials) {
          if (Object.keys(credentials).length) writes.set(profile, credentials)
        },
        remove(profile) { delete profile.credentialEntry },
      })
      if (write) {
        const sealed: string[] = []
        try {
          for (const [profile, credentials] of writes) {
            const encrypted = await call<string>('providerSealSecret', credentials)
              .catch(() => { throw new ProviderFailure('keychain_unavailable') })
            sealed.push(encrypted)
            profile.credentialEntry = { ...credentialInfo(credentials), encrypted }
          }
          await call('providerSave', state)
        } catch (error) {
          await Promise.allSettled(sealed.map((secret) => call('providerRemoveSecret', secret)))
          throw error
        }
      }
      return result
    })
    pending = task.catch(() => {})
    return task
  }
  return { kind: 'system', read: (work) => access(false, work), update: (work) => access(true, work) }
}

function chooseProfile(state: StoredState<Entry>, id: unknown) {
  return state.profiles.find((profile) => profile.id === id)
}

function forGeneration(state: StoredState<Entry>, request: GenerateRequest) {
  const selected = state.routing.byFeature[request.feature]
  return chooseProfile(state, request.profileId ?? (selected === undefined ? state.routing.defaultProfileId : selected))
}

function callService(method: keyof ProviderMethods, args: unknown[]) {
  const [input] = args
  const target = input as { id?: string; profileId?: string; reuseCredentialsFrom?: string } | undefined
  const service = createProviderService(store((state) => {
    if (method === 'testConnection' || method === 'listModels') {
      return chooseProfile(state, target?.profileId ?? target?.reuseCredentialsFrom)
    }
    if (method === 'saveProfile') {
      const previous = chooseProfile(state, target?.id)
      const next = input as SaveProfileInput
      if (previous && next?.config && parseBaseUrl(previous.config.baseUrl).origin === parseBaseUrl(next.config.baseUrl).origin) return previous
    }
  }, method === 'saveProfile' ? input as SaveProfileInput : undefined), client)
  // Rust checks the method allowlist and the window role before forwarding.
  const invokeMethod = service[method] as (...args: unknown[]) => Promise<unknown>
  return invokeMethod(...args)
}

interface Run {
  controller: AbortController
  iterator: AsyncIterator<RunEvent>
}

interface Packet {
  id?: string
  operation: 'providerCall' | 'providerStart' | 'providerNext' | 'providerCancel' | 'providerRelease' | 'providerClearOwner'
  owner: string
  args: unknown[]
}

export async function startProviderHost() {
  const runs = new Map<string, Run>()
  const channel = new Channel<Packet>()
  function release(key: string) {
    const run = runs.get(key)
    if (!run) return
    runs.delete(key)
    run.controller.abort()
    void run.iterator.return?.().catch(() => {})
  }
  async function process({ operation, owner, args }: Packet) {
    const [first, second] = args
    const key = `${owner}:${first}`
    if (operation === 'providerCall') return callService(first as keyof ProviderMethods, second as unknown[])
    if (operation === 'providerStart') {
      if (runs.has(key) || runs.size >= 32) return false
      const controller = new AbortController()
      const request = second as GenerateRequest
      const service = createProviderService(store((state) => forGeneration(state, request)), client)
      const iterator = service.generate(request, controller.signal)[Symbol.asyncIterator]()
      runs.set(key, { controller, iterator })
      return true
    }
    if (operation === 'providerClearOwner') {
      for (const key of runs.keys()) if (key.startsWith(`${owner}:`)) release(key)
      return null
    }
    const run = runs.get(key)
    if (!run) return null
    if (operation === 'providerCancel') run.controller.abort()
    else if (operation === 'providerRelease') release(key)
    else if (operation === 'providerNext') {
      const { done, value } = await run.iterator.next()
      if (done || value.type !== 'delta') release(key)
      return value ?? null
    }
    return null
  }
  channel.onmessage = (packet) => {
    void process(packet).catch((error) => failureResult(error)).then((result) => {
      if (packet.id) return invoke('provider_result', { id: packet.id, result })
    }).catch(console.error)
  }
  await invoke('provider_connect', { channel })
}
