import manifestData from '../public/locales/manifest.json'
import { formatMessage, isLocale, parseLanguagePack, systemLocale } from '../shared/language-packs.mjs'
import type { LanguageManifest, LanguagePack, Locale } from '../shared/language-packs.mjs'

const manifest = manifestData as LanguageManifest
const preference = 'new-world:language'
const tauriPackCacheKey = 'new-world:tauri-language'
const languageReloadedKey = 'new-world:language-reloaded'
let messages: Record<string, string> = {}
export let locale: Locale = 'en'

export function t(key: string, values?: unknown[]) {
  return formatMessage(messages, key, values)
}

async function verify(bytes: Uint8Array, selected: Locale) {
  const digest = await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes))
  const hash = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('')
  if (hash !== manifest.packs[selected].sha256) throw new Error('Invalid language pack checksum')
  return parseLanguagePack(bytes, manifest, selected)
}

function cached(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}

async function webPack(selected: Locale) {
  const key = `new-world:pack:${manifest.version}:${selected}`
  const stored = cached(key)
  if (stored) {
    try { return await verify(new TextEncoder().encode(stored), selected) } catch { /* Fetch a fresh copy if the cache is damaged. */ }
  }
  const metadata = manifest.packs[selected]
  const response = await fetch(new URL(`./locales/${metadata.file}`, document.baseURI), {
    credentials: 'omit', signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok || !response.body) throw new Error('Language pack download failed')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > metadata.size) throw new Error('Language pack exceeds expected size')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  const pack = await verify(bytes, selected)
  try { localStorage.setItem(key, new TextDecoder().decode(bytes)) } catch { /* Reading remains available when the browser cannot cache data. */ }
  return pack
}

function usePack(pack: LanguagePack) {
  if (!isLocale(pack.locale) || manifest.keys.some((key) => typeof pack.messages?.[key] !== 'string')) throw new Error('Invalid language pack')
  locale = pack.locale
  messages = pack.messages
  document.documentElement.lang = locale
}

function readTauriPackCache(expected?: { locale: string; sha256: string }): LanguagePack | null {
  if (!expected || !isLocale(expected.locale)) return null
  if (manifest.packs[expected.locale]?.sha256 !== expected.sha256) return null
  const raw = cached(tauriPackCacheKey)
  if (!raw) return null
  try {
    const entry = JSON.parse(raw) as { locale?: unknown; sha256?: unknown; pack?: LanguagePack }
    if (entry.locale !== expected.locale || entry.sha256 !== expected.sha256 || !entry.pack) return null
    if (!isLocale(entry.pack.locale) || entry.pack.locale !== expected.locale) return null
    if (manifest.keys.some((key) => typeof entry.pack?.messages?.[key] !== 'string')) return null
    return entry.pack
  } catch {
    return null
  }
}

function writeTauriPackCache(pack: LanguagePack) {
  if (!isLocale(pack.locale)) return
  const sha256 = manifest.packs[pack.locale]?.sha256
  if (!sha256) return
  try {
    localStorage.setItem(tauriPackCacheKey, JSON.stringify({ locale: pack.locale, sha256, pack }))
  } catch { /* Reading remains available when storage is full or disabled. */ }
}

// The website and /app/ share an origin. Only an explicit website choice
// influences first launch. The app's own language always wins on later visits.
function websiteLocale(): Locale | undefined {
  for (const value of [new URLSearchParams(location.search).get('lang'), cached('nw-site-lang')]) {
    if (value === 'zh') return 'zh-CN'
    if (value === 'en') return 'en'
  }
}

export async function initializeLanguage() {
  const desktop = window.newWorldDesktop
  if (desktop?.getLanguage) {
    let switched = false
    try {
      switched = sessionStorage.getItem(languageReloadedKey) !== null
      if (switched) sessionStorage.removeItem(languageReloadedKey)
    } catch { /* Session storage may be unavailable. */ }
    if (!switched) {
      const hit = readTauriPackCache(window.__NEW_WORLD_TAURI__?.language)
      if (hit) {
        usePack(hit)
        return
      }
    }
    const pack = await desktop.getLanguage()
    usePack(pack)
    writeTauriPackCache(pack)
    return
  }
  const saved = cached(preference)
  const selected = isLocale(saved) ? saved : (!desktop && websiteLocale()) || systemLocale(navigator.language)
  usePack(await webPack(selected))
  if (!isLocale(saved)) {
    try { localStorage.setItem(preference, selected) } catch { /* The browser may disallow persistent storage. */ }
  }
}

export async function changeLanguage(selected: Locale) {
  if (!isLocale(selected)) throw new Error('Unsupported language')
  const desktop = window.newWorldDesktop
  const pack = desktop?.setLanguage ? await desktop.setLanguage(selected) : await webPack(selected)
  if (!desktop?.setLanguage) localStorage.setItem(preference, selected)
  else {
    writeTauriPackCache(pack)
    try { sessionStorage.setItem(languageReloadedKey, pack.locale) } catch { /* Reload falls back to IPC. */ }
  }
  usePack(pack)
}
