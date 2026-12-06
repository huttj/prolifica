import puppeteer, { type Browser } from '@cloudflare/puppeteer'
import { signIsle } from './auth'

/**
 * Static previews. Cards, the map and the library show a picture of an isle instead of running it:
 * a live page per card is slow and heavy. A headless browser (Cloudflare Browser Rendering) opens the
 * isle the way a visitor would and takes one screenshot per version, kept in R2 next to the blobs.
 *
 * Shots are taken after a publish, and lazily when a card asks for one that's missing or stale, so
 * isles from before this existed fill in on their own.
 */

export const SHOT_W = 1280
export const SHOT_H = 800
const RETRY_MS = 3 * 60 * 1000

const MAX_H = 2000

export const shotKey = (isleId: string, version: number) => `shots/${isleId}/v${version}.webp`
/** The same picture in dark mode, for people whose system is dark; it uses the same rects. */
export const darkKey = (isleId: string, version: number) => `shots/${isleId}/v${version}.dark.webp`
/** Where marked pieces sit in the picture, so the library can show just that piece. */
export const rectsKey = (isleId: string, version: number) => `shots/${isleId}/v${version}.json`
/** The top of the page at about 1.91:1, as JPEG, for link previews (og:image); not every unfurler takes WebP. */
export const ogKey = (isleId: string, version: number) => `shots/${isleId}/v${version}.og.jpg`
export const OG_H = 670

export interface ShotRects {
  width: number
  height: number
  /** selector -> [x, y, w, h] in the picture's pixels */
  rects: Record<string, [number, number, number, number]>
}

interface ShotRow {
  id: string
  version: number
  visibility: string
  shot_version: number | null
  shot_at: number | null
  squashes: number
}

/**
 * Take the shots of the isle's current version unless it has them, or they are being taken already.
 * With `retake`, take only the pictures that the current shot is missing: shots from before link
 * previews have no og picture, and shots from before dark mode have no dark picture.
 */
export async function shootIsle(env: Env, isleId: string, islesOrigin: string, retake = false): Promise<void> {
  const row = await env.DB.prepare('SELECT id, version, visibility, shot_version, shot_at, squashes FROM isles WHERE id = ? AND deleted_at IS NULL').bind(isleId).first<ShotRow>()
  if (!row) return
  const current = row.shot_version === row.version
  if (current && !retake) return
  const need = current
    ? { og: !(await env.BLOBS.head(ogKey(row.id, row.version))), light: false, dark: !(await env.BLOBS.head(darkKey(row.id, row.version))) }
    : { og: true, light: true, dark: true }
  if (!need.og && !need.light && !need.dark) return
  const now = Date.now()
  // claim it, so a burst of card views takes one shot, not many
  const claimed = await env.DB.prepare('UPDATE isles SET shot_at = ? WHERE id = ? AND (shot_at IS NULL OR shot_at < ?)')
    .bind(now, row.id, now - RETRY_MS)
    .run()
  if (!claimed.meta.changes) return

  let url = `${islesOrigin}/${row.id}?v=${row.version}`
  if (row.visibility === 'private') url += `&g=${encodeURIComponent(await signIsle(env, row.id))}`
  const browser = await puppeteer.launch(env.BROWSER)
  try {
    let page = need.og || need.light ? await openIsle(browser, url, 'light') : null
    if (page && need.og) {
      const og = await page.screenshot({ type: 'jpeg', quality: 80, clip: { x: 0, y: 0, width: SHOT_W, height: OG_H } })
      await env.BLOBS.put(ogKey(row.id, row.version), og, { httpMetadata: { contentType: 'image/jpeg' } })
    }
    if (page && need.light) {
      const marked = await env.DB.prepare(`SELECT DISTINCT json_extract(anchor, '$.selector') AS s FROM marks WHERE isle_id = ? AND anchor IS NOT NULL LIMIT 200`)
        .bind(row.id)
        .all<{ s: string | null }>()
      // the page down to MAX_H (cards show its top; the library crops pieces out of it)
      const rects = (await page.evaluate(
        `(() => {
          const out = {}
          const add = (sel, el) => { const r = el.getBoundingClientRect(); if (r.width && r.height) out[sel] = [r.left + scrollX, r.top + scrollY, r.width, r.height].map(Math.round) }
          for (const el of [...document.querySelectorAll('[data-pid]')].slice(0, 400)) add('[data-pid=' + JSON.stringify(el.getAttribute('data-pid')) + ']', el)
          for (const sel of ${JSON.stringify(marked.results.map((m) => m.s).filter(Boolean))}) { try { const el = document.querySelector(sel); if (el) add(sel, el) } catch {} }
          return { height: Math.min(${MAX_H}, Math.max(document.documentElement.scrollHeight, innerHeight)), rects: out }
        })()`,
      )) as { height: number; rects: ShotRects['rects'] }
      const image = await page.screenshot({ type: 'webp', quality: 80, clip: { x: 0, y: 0, width: SHOT_W, height: rects.height }, captureBeyondViewport: true })
      await env.BLOBS.put(shotKey(row.id, row.version), image, { httpMetadata: { contentType: 'image/webp' } })
      const meta: ShotRects = { width: SHOT_W, height: rects.height, rects: rects.rects }
      await env.BLOBS.put(rectsKey(row.id, row.version), JSON.stringify(meta), { httpMetadata: { contentType: 'application/json' } })
    }
    if (need.dark) {
      // a fresh load in dark mode: many pages read the scheme only when they start
      await page?.close()
      page = await openIsle(browser, url, 'dark')
      const height = (await page.evaluate(`Math.min(${MAX_H}, Math.max(document.documentElement.scrollHeight, innerHeight))`)) as number
      const image = await page.screenshot({ type: 'webp', quality: 80, clip: { x: 0, y: 0, width: SHOT_W, height }, captureBeyondViewport: true })
      await env.BLOBS.put(darkKey(row.id, row.version), image, { httpMetadata: { contentType: 'image/webp' } })
    }
    if (current) return
    // (unless its history was squashed meanwhile, renumbering the version this shows)
    const done = await env.DB.prepare('UPDATE isles SET shot_version = ? WHERE id = ? AND version = ? AND squashes = ? AND (shot_version IS NULL OR shot_version < ?)').bind(row.version, row.id, row.version, row.squashes, row.version).run()
    // the og picture stays: a link to that version keeps its own preview
    if (done.meta.changes && row.shot_version) await env.BLOBS.delete([shotKey(row.id, row.shot_version), rectsKey(row.id, row.shot_version), darkKey(row.id, row.shot_version)])
  } finally {
    await browser.close()
  }
}

async function openIsle(browser: Browser, url: string, scheme: 'light' | 'dark' = 'light') {
  const page = await browser.newPage()
  await page.setViewport({ width: SHOT_W, height: SHOT_H, deviceScaleFactor: 1 })
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }])
  await page.goto(url, { waitUntil: 'networkidle0', timeout: 25_000 }).catch(() => {})
  // let charts finish drawing and anything animated settle
  await new Promise((r) => setTimeout(r, 1500))
  return page
}

/**
 * The og picture of an older version, for a link to it (isles.prolifica.app/<isle>?v=<n>). Versions
 * shot since og pictures are kept have one already; this fills in the ones from before, when asked.
 */
export async function shootOldVersion(env: Env, isleId: string, version: number, islesOrigin: string): Promise<void> {
  const row = await env.DB.prepare('SELECT id, version, visibility, squashes FROM isles WHERE id = ? AND deleted_at IS NULL').bind(isleId).first<Pick<ShotRow, 'id' | 'version' | 'visibility' | 'squashes'>>()
  if (!row || version >= row.version) return
  const now = Date.now()
  const claimed = await env.DB.prepare('UPDATE isle_versions SET og_at = ? WHERE isle_id = ? AND version = ? AND (og_at IS NULL OR og_at < ?)')
    .bind(now, row.id, version, now - RETRY_MS)
    .run()
  if (!claimed.meta.changes) return

  let url = `${islesOrigin}/${row.id}?v=${version}`
  if (row.visibility === 'private') url += `&g=${encodeURIComponent(await signIsle(env, row.id))}`
  const browser = await puppeteer.launch(env.BROWSER)
  try {
    const page = await openIsle(browser, url)
    const og = await page.screenshot({ type: 'jpeg', quality: 80, clip: { x: 0, y: 0, width: SHOT_W, height: OG_H } })
    await env.BLOBS.put(ogKey(row.id, version), og, { httpMetadata: { contentType: 'image/jpeg' } })
    // a squash meanwhile renumbered the versions: this picture may be of another one now
    const after = await env.DB.prepare('SELECT squashes FROM isles WHERE id = ?').bind(row.id).first<{ squashes: number }>()
    if (after?.squashes !== row.squashes) await env.BLOBS.delete(ogKey(row.id, version))
  } finally {
    await browser.close()
  }
}

export function shootOldLater(ctx: { waitUntil(p: Promise<unknown>): void }, env: Env, isleId: string, version: number, islesOrigin: string) {
  ctx.waitUntil(shootOldVersion(env, isleId, version, islesOrigin).catch((e) => console.error('old shot failed', isleId, version, e)))
}

/** Fire and forget, logging failures (a missing shot only means a placeholder). */
export function shootLater(ctx: { waitUntil(p: Promise<unknown>): void } | undefined, env: Env, isleId: string, islesOrigin: string, retake = false) {
  const p = shootIsle(env, isleId, islesOrigin, retake).catch((e) => console.error('shot failed', isleId, e))
  if (ctx) ctx.waitUntil(p)
}

// ---- checking: what an agent sees when it tests the isle it just published ----

export interface IsleCheck {
  url: string
  width: number
  height: number
  scheme: 'light' | 'dark'
  /** script errors and console errors, in order */
  errors: string[]
  /** requests that failed or came back 4xx/5xx (data slots included) */
  failed: string[]
  /** each data slot the page asked for, and how it went */
  slots: { slot: string; status: number }[]
  /** the visible text, trimmed, so an empty or stuck page is obvious */
  text: string
  /** the page is taller or wider than the window */
  scroll: { width: number; height: number }
  image: Uint8Array
}

/**
 * Open an isle the way a visitor would (any width, light or dark), wait for it to settle, and report
 * what went wrong along with a screenshot. Access is the caller's to check first.
 */
export async function checkIsle(env: Env, isle: { id: string; version: number; visibility: string }, islesOrigin: string, opts: { width?: number; height?: number; dark?: boolean; wait?: number } = {}): Promise<IsleCheck> {
  const width = Math.max(320, Math.min(1920, Math.round(opts.width ?? SHOT_W)))
  const height = Math.max(320, Math.min(1400, Math.round(opts.height ?? SHOT_H)))
  let url = `${islesOrigin}/${isle.id}?v=${isle.version}`
  if (isle.visibility === 'private') url += `&g=${encodeURIComponent(await signIsle(env, isle.id))}`
  const errors: string[] = []
  const failed: string[] = []
  const slots: IsleCheck['slots'] = []
  // data at /d/<hash> does not name its slot; the page's bindings say which slots have that hash
  const byHash: { hash: string; status: number }[] = []
  const browser = await puppeteer.launch(env.BROWSER)
  try {
    const page = await browser.newPage()
    await page.setViewport({ width, height, deviceScaleFactor: 1 })
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: opts.dark ? 'dark' : 'light' }])
    page.on('pageerror', (e) => errors.push(`error: ${(e as Error).message ?? String(e)}`.slice(0, 500)))
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`.slice(0, 500)) })
    page.on('requestfailed', (r) => failed.push(`${r.url()} (${r.failure()?.errorText ?? 'failed'})`.slice(0, 300)))
    page.on('response', (r) => {
      const m = /\/data\/([A-Za-z_][\w-]{0,40})(\?|$)/.exec(new URL(r.url()).pathname + '?')
      if (m && r.url().startsWith(`${islesOrigin}/${isle.id}/data/`)) slots.push({ slot: m[1]!, status: r.status() })
      const h = /^\/d\/([0-9a-f]{64})$/.exec(new URL(r.url()).pathname)
      if (h && r.url().startsWith(`${islesOrigin}/d/`)) byHash.push({ hash: h[1]!, status: r.status() })
      if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) failed.push(`${r.url()} (${r.status()})`.slice(0, 300))
    })
    await page.goto(url, { waitUntil: 'networkidle0', timeout: 25_000 }).catch((e) => errors.push(`load: ${(e as Error).message}`))
    await new Promise((r) => setTimeout(r, Math.max(0, Math.min(8000, opts.wait ?? 1500))))
    const info = (await page.evaluate(
      `(() => ({ text: (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim().slice(0, 1500), sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, bindings: (window.__PROLIFICA__ || {}).bindings || {} }))()`,
    )) as { text: string; sw: number; sh: number; bindings: Record<string, { blob?: string } | null> }
    for (const { hash, status } of byHash) {
      for (const [slot, b] of Object.entries(info.bindings)) if (b?.blob === hash) slots.push({ slot, status })
    }
    const image = (await page.screenshot({ type: 'jpeg', quality: 70 })) as Uint8Array
    return { url, width, height, scheme: opts.dark ? 'dark' : 'light', errors, failed, slots, text: info.text, scroll: { width: info.sw, height: info.sh }, image }
  } finally {
    await browser.close()
  }
}
