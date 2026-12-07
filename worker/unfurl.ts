import { privateHost } from './fetchout'

/**
 * Link previews for any web page, as X and Slack make them: the Worker reads the page once (only the
 * head of its HTML), keeps what it says about itself in D1, and keeps a copy of its image in R2. Isles
 * show cards for links without a fetch of their own (most sites do not allow one from a browser).
 *
 *   GET /api/unfurl?url=<page>        the preview as JSON (Preview), CORS *
 *   GET /api/unfurl/image?url=<page>  the page's image (the copy), CORS *
 *
 * The image route takes the page's address, not the image's, so it is not an open image proxy.
 */

const DAY = 24 * 60 * 60 * 1000
export const TEXT_TTL = 30 * DAY
export const IMAGE_TTL = 180 * DAY
export const FAILURE_TTL = DAY

const MAX_URL = 2048
const MAX_REDIRECTS = 5
const MAX_HTML = 1024 * 1024
const MAX_IMAGE = 5 * 1024 * 1024
const TIMEOUT = 10_000
const USER_AGENT = 'Mozilla/5.0 (compatible; ProlificaBot/1.0; +https://prolifica.app)'

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>

/** What a page says about itself, as /api/unfurl gives it. */
export type Preview = {
  url: string
  final_url: string | null
  title: string | null
  description: string | null
  site_name: string | null
  /** the copy of the page's image on this app (/api/unfurl/image?url=…), or null when the page names none */
  image: string | null
  /** the image's own address, as the page names it */
  image_source: string | null
  fetched_at: number
  /** why the page could not be read; the other fields are then null */
  error: string | null
}

export type UnfurlRow = {
  url: string
  final_url: string | null
  title: string | null
  description: string | null
  site_name: string | null
  image_url: string | null
  error: string | null
  failures: number
  fetched_at: number
  image_type: string | null
  image_size: number | null
  image_error: string | null
  image_failures: number
  image_at: number | null
}

export class UnfurlError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

/** Why an address is refused, or null when it may be fetched. */
function refusal(url: URL): string | null {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'Only http and https addresses'
  if (url.username || url.password) return 'Addresses with a user name or password are refused'
  if (privateHost(url.hostname.toLowerCase().replace(/^\[|\]$/g, ''))) return 'Private addresses are off limits'
  if (url.port && !['80', '443', '8080', '8443'].includes(url.port)) return 'Only the usual web ports'
  return null
}

/** The address a preview is kept under: http(s), no #fragment. Throws UnfurlError(400) for anything else. */
export function normalizeUrl(raw: string | null): string {
  if (!raw) throw new UnfurlError(400, 'Give the page as ?url=')
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new UnfurlError(400, 'Not a web address')
  }
  const why = refusal(url)
  if (why) throw new UnfurlError(400, why)
  url.hash = ''
  const s = url.toString()
  if (s.length > MAX_URL) throw new UnfurlError(400, `Addresses up to ${MAX_URL} characters`)
  return s
}

// ---- reading the head of a page ----

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" }

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

const clean = (s: string | undefined, max: number): string | null => {
  if (!s) return null
  const t = decodeEntities(s).replace(/\s+/g, ' ').trim()
  if (!t) return null
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  // skip the tag name
  const body = tag.replace(/^<\s*[a-z]+/i, '').replace(/\/?>$/, '')
  for (let m; (m = re.exec(body)); ) out[m[1]!.toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? ''
  return out
}

export type Head = { title: string | null; description: string | null; site_name: string | null; image: string | null; refresh: string | null }

/** The preview fields in the head of an HTML page. Relative addresses resolve against base (the final page URL). */
export function parseHead(html: string, base: string): Head {
  const head = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, '')
  const meta = new Map<string, string>()
  let refresh: string | null = null
  for (const m of head.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const a = attrs(m[0])
    const key = (a.property ?? a.name ?? a.itemprop ?? '').toLowerCase().trim()
    if (key && a.content !== undefined && !meta.has(key)) meta.set(key, a.content)
    if (a['http-equiv']?.toLowerCase() === 'refresh' && a.content) {
      const r = /url\s*=\s*['"]?([^'"]+)/i.exec(a.content)
      if (r) refresh = r[1]!.trim()
    }
  }
  const first = (...keys: string[]) => keys.map((k) => meta.get(k)).find((v) => v && v.trim())
  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(head)?.[1]
  const resolve = (u: string | undefined) => {
    if (!u) return null
    try {
      const url = new URL(decodeEntities(u.trim()), base)
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
    } catch {
      return null
    }
  }
  return {
    title: clean(first('og:title', 'twitter:title') ?? titleTag, 300),
    description: clean(first('og:description', 'twitter:description', 'description'), 1000),
    site_name: clean(first('og:site_name', 'application-name', 'twitter:site'), 100),
    image: resolve(first('og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src', 'image')),
    refresh: resolve(refresh ?? undefined),
  }
}

// ---- fetching ----

type Got = { res: Response; url: string }

/** Fetches with each redirect checked (at most MAX_REDIRECTS); throws Error with a message for the preview. */
async function fetchChecked(fetcher: Fetcher, start: string, accept: string, hops = 0): Promise<Got> {
  let url = start
  for (let i = hops; ; i++) {
    const why = refusal(new URL(url))
    if (why) throw new Error(why)
    let res: Response
    try {
      res = await fetcher(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT),
        headers: { 'user-agent': USER_AGENT, accept, 'accept-language': 'en' },
      })
    } catch (e) {
      throw new Error(`Could not reach the site: ${e instanceof Error ? e.message : String(e)}`)
    }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (!location) return { res, url }
    await res.body?.cancel()
    if (i >= MAX_REDIRECTS) throw new Error(`More than ${MAX_REDIRECTS} redirects`)
    try {
      url = new URL(location, url).toString()
    } catch {
      throw new Error('The site redirects to a bad address')
    }
  }
}

/** Reads a body up to max bytes; with stop, ends early once stop(the last chunk) is true. */
async function readUpTo(res: Response, max: number, stop?: (chunk: Uint8Array) => boolean): Promise<{ bytes: Uint8Array<ArrayBuffer>; over: boolean }> {
  const reader = res.body?.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  let over = false
  if (reader)
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      parts.push(value)
      size += value.length
      if (size > max) {
        over = true
        break
      }
      if (stop?.(value)) break
    }
  if (reader) await reader.cancel().catch(() => {})
  const bytes = new Uint8Array(Math.min(size, max))
  let at = 0
  for (const p of parts) {
    const n = Math.min(p.length, bytes.length - at)
    bytes.set(p.subarray(0, n), at)
    at += n
    if (at >= bytes.length) break
  }
  return { bytes, over }
}

/** Bytes as one character each (enough to look for ASCII markup in any charset). */
function bytesText(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192))
  return s
}

function decodeHtml(bytes: Uint8Array, contentType: string | null): string {
  let charset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType ?? '')?.[1]
  if (!charset) charset = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(bytesText(bytes.subarray(0, 2048)))?.[1]
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

const END_OF_HEAD = /<\/head\s*>|<body[\s>]/i

type PageResult = { final_url: string; title: string | null; description: string | null; site_name: string | null; image_url: string | null }

/** Reads a page's preview: only the head of its HTML (up to 1 MB). Throws Error with a message on failure. */
export async function readPage(fetcher: Fetcher, url: string): Promise<PageResult> {
  let hops = 0
  let at = url
  for (;;) {
    const { res, url: final } = await fetchChecked(fetcher, at, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', hops)
    if (!res.ok) {
      await res.body?.cancel()
      throw new Error(`The site answered ${res.status}${res.statusText ? ' ' + res.statusText : ''}`)
    }
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
    const name = decodeURIComponent(new URL(final).pathname.split('/').filter(Boolean).pop() ?? '') || null
    const site = new URL(final).hostname.replace(/^www\./, '')
    if (type.startsWith('image/')) {
      await res.body?.cancel()
      return { final_url: final, title: name, description: null, site_name: site, image_url: final }
    }
    if (type && type !== 'text/html' && type !== 'application/xhtml+xml') {
      await res.body?.cancel()
      return { final_url: final, title: name, description: null, site_name: site, image_url: null }
    }
    // stop at the end of the head; a tail of the last chunk is enough to see </head> or <body
    let tail = ''
    const { bytes } = await readUpTo(res, MAX_HTML, (chunk) => {
      const text = tail + bytesText(chunk)
      tail = text.slice(-16)
      return END_OF_HEAD.test(text)
    })
    const html = decodeHtml(bytes, res.headers.get('content-type'))
    const head = parseHead(html, final)
    // a page that only sends the reader on (<meta http-equiv="refresh">), as t.co does for browsers
    if (head.refresh && !head.image && hops < MAX_REDIRECTS && head.refresh !== final) {
      hops++
      at = head.refresh
      continue
    }
    const page = { final_url: final, title: head.title, description: head.description, site_name: head.site_name ?? site, image_url: head.image }
    return YOUTUBE.test(new URL(final).hostname) ? youtube(fetcher, page) : page
  }
}

const YOUTUBE = /^((www|m|music)\.)?youtube\.com$|^youtu\.be$/i
const YOUTUBE_DEFAULT = /^Enjoy the videos and music you love, upload original content/i

/**
 * YouTube's page gives every Short and every gone video its site-wide description, and a gone or
 * restricted video the title "- YouTube" with no image. Its oEmbed has the real title and thumbnail;
 * when oEmbed does not know the video either, the video is unavailable.
 */
async function youtube(fetcher: Fetcher, page: PageResult): Promise<PageResult> {
  if (page.description && YOUTUBE_DEFAULT.test(page.description)) page.description = null
  if (page.title && page.title !== '- YouTube' && page.image_url) return page
  const { res } = await fetchChecked(fetcher, `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(page.final_url)}`, 'application/json')
  const { bytes } = await readUpTo(res, 64 * 1024)
  if (!res.ok) throw new Error('YouTube says this video is unavailable')
  let o: { title?: unknown; thumbnail_url?: unknown; provider_name?: unknown }
  try {
    o = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new Error('YouTube says this video is unavailable')
  }
  const thumb = typeof o.thumbnail_url === 'string' && /^https:\/\//.test(o.thumbnail_url) ? o.thumbnail_url : null
  return { ...page, title: clean(typeof o.title === 'string' ? o.title : undefined, 300) ?? null, site_name: 'YouTube', image_url: page.image_url ?? thumb }
}

/** The type of a raster image from its first bytes, or null. Only these are kept and served. */
export function sniffImage(b: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to))
  if (b[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (ascii(0, 4) === 'GIF8') return 'image/gif'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  if (ascii(4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(8, 12))) return 'image/avif'
  return null
}

/** Fetches an image (up to 5 MB, a raster type by its bytes). Throws Error with a message on failure. */
export async function readImage(fetcher: Fetcher, url: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; type: string }> {
  const { res } = await fetchChecked(fetcher, url, 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1')
  if (!res.ok) {
    await res.body?.cancel()
    throw new Error(`The image's site answered ${res.status}`)
  }
  if (Number(res.headers.get('content-length') ?? 0) > MAX_IMAGE) {
    await res.body?.cancel()
    throw new Error('The image is over 5 MB')
  }
  const { bytes, over } = await readUpTo(res, MAX_IMAGE)
  if (over) throw new Error('The image is over 5 MB')
  const type = sniffImage(bytes)
  if (!type) throw new Error('Not a PNG, JPEG, GIF, WebP or AVIF image')
  return { bytes, type }
}

// ---- the kept previews ----

/** How long a kept preview holds: 30 days; a failure 1 day, then after a second failure in a row 30 days. */
export const textFresh = (row: UnfurlRow, now: number) => now - row.fetched_at < (row.error ? (row.failures >= 2 ? TEXT_TTL : FAILURE_TTL) : TEXT_TTL)
const imageFresh = (row: UnfurlRow, now: number) =>
  row.image_at !== null && now - row.image_at < (row.image_error ? (row.image_failures >= 2 ? IMAGE_TTL : FAILURE_TTL) : IMAGE_TTL)

export const imageKey = async (url: string) => {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url)))
  return `unfurl/${[...hash].map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

export type Limiter = () => Promise<boolean>

export class Unfurls {
  constructor(private env: Env, private origin: string, private allow: Limiter, private fetcher: Fetcher = (u, i) => fetch(u, i)) {}

  private async row(url: string) {
    return this.env.DB.prepare('SELECT * FROM unfurls WHERE url = ?').bind(url).first<UnfurlRow>()
  }

  private async limit() {
    if (!(await this.allow())) throw new UnfurlError(429, 'Too many new links at once; try again in a minute')
  }

  /** The kept row for a page, read again when it is stale. */
  async get(url: string, now = Date.now()): Promise<UnfurlRow> {
    const old = await this.row(url)
    if (old && textFresh(old, now)) return old
    await this.limit()
    let row: UnfurlRow
    try {
      const page = await readPage(this.fetcher, url)
      // the copy of the image stays when the page names the same image
      const same = old && old.image_url === page.image_url
      row = {
        url, ...page, error: null, failures: 0, fetched_at: now,
        image_type: same ? old.image_type : null, image_size: same ? old.image_size : null, image_error: same ? old.image_error : null,
        image_failures: same ? old.image_failures : 0, image_at: same ? old.image_at : null,
      }
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      // a page that worked before keeps its preview through a failure; it is tried again in a day
      if (old && !old.error) row = { ...old, fetched_at: now - TEXT_TTL + FAILURE_TTL }
      else
        row = {
          url, final_url: null, title: null, description: null, site_name: null, image_url: null, error, failures: (old?.failures ?? 0) + 1, fetched_at: now,
          image_type: null, image_size: null, image_error: null, image_failures: 0, image_at: null,
        }
    }
    await this.env.DB.prepare(
      `INSERT INTO unfurls (url, final_url, title, description, site_name, image_url, error, failures, fetched_at, image_type, image_size, image_error, image_failures, image_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(url) DO UPDATE SET final_url = excluded.final_url, title = excluded.title, description = excluded.description, site_name = excluded.site_name,
         image_url = excluded.image_url, error = excluded.error, failures = excluded.failures, fetched_at = excluded.fetched_at, image_type = excluded.image_type,
         image_size = excluded.image_size, image_error = excluded.image_error, image_failures = excluded.image_failures, image_at = excluded.image_at`,
    )
      .bind(row.url, row.final_url, row.title, row.description, row.site_name, row.image_url, row.error, row.failures, row.fetched_at,
        row.image_type, row.image_size, row.image_error, row.image_failures, row.image_at)
      .run()
    return row
  }

  preview(row: UnfurlRow): Preview {
    return {
      url: row.url,
      final_url: row.final_url,
      title: row.title,
      description: row.description,
      site_name: row.site_name,
      image: row.image_url && row.image_error === null ? `${this.origin}/api/unfurl/image?url=${encodeURIComponent(row.url)}` : null,
      image_source: row.image_url,
      fetched_at: row.fetched_at,
      error: row.error,
    }
  }

  /** The copy of a page's image: kept 180 days in R2; fetched once when there is none. */
  async image(url: string, now = Date.now()): Promise<{ body: ReadableStream | Uint8Array<ArrayBuffer>; type: string; size: number }> {
    const row = await this.get(url, now)
    if (!row.image_url) throw new UnfurlError(404, row.error ? `No preview: ${row.error}` : 'The page names no image')
    const key = await imageKey(url)
    if (imageFresh(row, now)) {
      if (row.image_error) throw new UnfurlError(404, row.image_error)
      const obj = await this.env.BLOBS.get(key)
      if (obj && row.image_type) return { body: obj.body, type: row.image_type, size: row.image_size ?? 0 }
    }
    // no limit here: a page gets one image fetch, and reading the page itself was limited
    try {
      const { bytes, type } = await readImage(this.fetcher, row.image_url)
      await this.env.BLOBS.put(key, bytes, { httpMetadata: { contentType: type } })
      await this.env.DB.prepare('UPDATE unfurls SET image_type = ?, image_size = ?, image_error = NULL, image_failures = 0, image_at = ? WHERE url = ?')
        .bind(type, bytes.length, now, url)
        .run()
      return { body: bytes, type, size: bytes.length }
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      const obj = row.image_type ? await this.env.BLOBS.get(key) : null
      // an image that worked before stays; it is tried again in a day
      if (obj && row.image_type && !row.image_error) {
        await this.env.DB.prepare('UPDATE unfurls SET image_at = ? WHERE url = ?').bind(now - IMAGE_TTL + FAILURE_TTL, url).run()
        return { body: obj.body, type: row.image_type, size: row.image_size ?? 0 }
      }
      await this.env.DB.prepare('UPDATE unfurls SET image_type = NULL, image_size = NULL, image_error = ?, image_failures = image_failures + 1, image_at = ? WHERE url = ?')
        .bind(error, now, url)
        .run()
      throw new UnfurlError(404, error)
    }
  }
}
