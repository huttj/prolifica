import { appOrigin, islesOrigin, verifyIsle } from './auth'
import { isleShareTags } from './pages'
import { shotTag, type IsleRow } from './store'

/**
 * isles.prolifica.app: where people's pages run. A different origin from the app, so an isle's
 * script can never read the app's cookies, storage or API as the viewer. It serves four things:
 *
 *   /<isle>?v=&g=          the page, with the bridge injected
 *   /<isle>/data/<slot>    the data bound to that slot
 *   /d/<sha256>            data by its hash, for every isle that binds the same bytes (one download for all of them)
 *   /bridge.js             the bridge itself (from the app's static assets)
 *
 * Public and unlisted isles are open to anyone; a private one needs the signed grant (g) the app hands its owner.
 * The current version of a public or unlisted isle gets its data from /d/<hash>; a private isle and an older
 * version get it from /<isle>/data/<slot>.
 */

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}

function escapeScriptJson(value: unknown) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

export function injectBridge(html: string, config: unknown, preload: string[] = [], share = ''): string {
  // the data starts downloading alongside the page instead of after the isle's script asks for it
  const early = share + preload.map((href) => `<link rel="preload" href="${href.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`)}" as="fetch" crossorigin="anonymous">`).join('')
  const tags = `${early}<script>window.__PROLIFICA__=${escapeScriptJson(config)}</script><script src="/bridge.js"></script>`
  const head = /<head(\s[^>]*)?>/i.exec(html)
  if (head) return html.slice(0, head.index + head[0].length) + tags + html.slice(head.index + head[0].length)
  const doc = /<html(\s[^>]*)?>/i.exec(html)
  if (doc) return html.slice(0, doc.index + doc[0].length) + `<head>${tags}</head>` + html.slice(doc.index + doc[0].length)
  const doctype = /<!doctype[^>]*>/i.exec(html)
  if (doctype) return html.slice(0, doctype.index + doctype[0].length) + tags + html.slice(doctype.index + doctype[0].length)
  return tags + html
}

function notFound(message = 'No such isle') {
  return new Response(message, { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS } })
}

const IMMUTABLE = 'public, max-age=31536000, immutable'

/** A blob's bytes as data: the same headers on the per-isle route and on /d/<hash>. */
async function dataResponse(request: Request, env: Env, hash: string, contentType: string, cacheControl: string): Promise<Response> {
  const etag = `"${hash}"`
  if (request.headers.get('if-none-match')?.includes(hash)) return new Response(null, { status: 304, headers: { etag, 'cache-control': cacheControl, ...SECURITY_HEADERS } })
  const obj = await env.BLOBS.get(`blobs/${hash}`)
  if (!obj) return notFound('The data is missing')
  const type = contentType.startsWith('text/') && !contentType.includes('charset') ? `${contentType}; charset=utf-8` : contentType
  return new Response(obj.body, {
    headers: {
      'content-type': type,
      'cache-control': cacheControl,
      etag,
      // an svg (or anything) opened directly must not run script with this origin
      'content-security-policy': "default-src 'none'; img-src * data:; style-src 'unsafe-inline'",
      'access-control-allow-origin': '*',
      ...SECURITY_HEADERS,
    },
  })
}

/**
 * /d/<hash>: anyone may read these bytes, because data with them is public, or a public or unlisted isle
 * binds data with them now. Bytes that only private isles and private data have are not found here, so a
 * hash that gets out gives nothing. The content type is the blob's (from its first upload), so the
 * response is the same for every isle that asks.
 */
export async function sharedBlob(request: Request, env: Env, hash: string): Promise<Response> {
  const row = await env.DB.prepare(
    `SELECT COALESCE(bl.content_type, d.content_type) AS content_type FROM datasets d LEFT JOIN blobs bl ON bl.hash = d.blob
     WHERE d.blob = ?1 AND d.deleted_at IS NULL AND (d.public = 1 OR EXISTS (
       SELECT 1 FROM edges b JOIN isles i ON i.id = b.src_id
       WHERE b.dst_kind = 'dataset' AND b.dst_id = d.id AND b.rel = 'binds' AND b.src_kind = 'isle' AND i.deleted_at IS NULL AND i.visibility != 'private'))
     LIMIT 1`,
  )
    .bind(hash)
    .first<{ content_type: string }>()
  if (!row) return notFound('No such data')
  return dataResponse(request, env, hash, row.content_type, IMMUTABLE)
}

export async function handleIslesHost(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 })
  if (url.pathname === '/bridge.js' || url.pathname === '/favicon.ico') return env.ASSETS.fetch(request)
  if (url.pathname === '/') return Response.redirect(appOrigin(request, env), 302)
  const shared = /^\/d\/([0-9a-f]{64})$/.exec(url.pathname)
  if (shared) return sharedBlob(request, env, shared[1]!)

  const m = /^\/([a-z0-9]{6,16})(?:\/data\/([A-Za-z_][\w-]{0,40}))?\/?$/.exec(url.pathname)
  if (!m) return notFound()
  const [, isleId, slot] = m
  const isle = await env.DB.prepare('SELECT i.*, u.handle AS owner_handle FROM isles i LEFT JOIN users u ON u.id = i.owner_id WHERE i.id = ? AND i.deleted_at IS NULL')
    .bind(isleId)
    .first<IsleRow & { owner_handle: string | null }>()
  if (!isle) return notFound()
  const grant = url.searchParams.get('g')
  if (isle.visibility === 'private' && !(await verifyIsle(env, isle.id, grant))) return notFound()
  const cache = isle.visibility === 'private' ? 'private, no-store' : 'public, max-age=60'

  // ?v=<n> for an older version shows that version's page and data (the current one is on the isle itself)
  const v = Number(url.searchParams.get('v'))
  const old = Number.isInteger(v) && v > 0 && v < isle.version
  if (old) {
    const old = await env.DB.prepare('SELECT source_blob, bindings FROM isle_versions WHERE isle_id = ? AND version = ?').bind(isle.id, v).first<{ source_blob: string; bindings: string }>()
    if (!old) return notFound(`This isle has no version ${v}`)
    isle.source_blob = old.source_blob
    isle.bindings = old.bindings
    isle.version = v
  }

  if (slot) {
    const bindings = JSON.parse(isle.bindings || '{}') as Record<string, string>
    const datasetId = bindings[slot]
    if (!datasetId) return notFound(`This isle has no data in slot "${slot}"`)
    const d = await env.DB.prepare('SELECT blob, content_type FROM datasets WHERE id = ? AND deleted_at IS NULL').bind(datasetId).first<{ blob: string; content_type: string }>()
    if (!d) return notFound(`The data in slot "${slot}" was deleted`)
    // blobs are content-addressed: a URL naming the blob (?h=, which the bridge adds) never changes what it returns
    const h = url.searchParams.get('h')
    const pinned = !!h && h.length >= 12 && d.blob.startsWith(h)
    return dataResponse(request, env, d.blob, d.content_type, pinned && isle.visibility !== 'private' ? IMMUTABLE : cache)
  }

  const obj = await env.BLOBS.get(`blobs/${isle.source_blob}`)
  if (!obj) return notFound('The page is missing')
  const slots = JSON.parse(isle.slots || '{}') as Record<string, unknown>
  const bindings = JSON.parse(isle.bindings || '{}') as Record<string, string>
  const bound = Object.keys(bindings).length
    ? (
        await env.DB.prepare(`SELECT id, path, kind, content_type, blob FROM datasets WHERE id IN (${Object.values(bindings).map(() => '?').join(',')}) AND deleted_at IS NULL`)
          .bind(...Object.values(bindings))
          .all<{ id: string; path: string; kind: string; content_type: string; blob: string }>()
      ).results
    : []
  const byId = new Map(bound.map((d) => [d.id, d]))
  // the current version of a public or unlisted isle reads its data at /d/<hash>, the same URL in every isle with those bytes
  const shareData = isle.visibility !== 'private' && !old
  const config = {
    isle: { id: isle.id, title: isle.title, version: isle.version },
    version: url.searchParams.get('v'),
    slots,
    bindings: Object.fromEntries(
      Object.entries(bindings).map(([k, id]) => {
        const d = byId.get(id)
        return [k, d ? { id, path: d.path, kind: d.kind, contentType: d.content_type, hash: d.blob.slice(0, 16), blob: shareData ? d.blob : undefined } : null]
      }),
    ),
    grant: isle.visibility === 'private' ? grant : null,
    app: appOrigin(request, env),
    origin: islesOrigin(request, env),
  }
  // the same URLs the bridge's dataUrl() builds, for the kinds prolifica.data() fetches
  const preload = Object.entries(config.bindings).flatMap(([slot, b]) => {
    if (!b || b.kind === 'image' || b.kind === 'binary') return []
    if (b.blob) return [`/d/${b.blob}`]
    const q = new URLSearchParams()
    if (config.version) q.set('v', config.version)
    if (config.grant) q.set('g', config.grant)
    q.set('h', b.hash)
    return [`/${isle.id}/data/${encodeURIComponent(slot)}?${q}`]
  })
  const html = await obj.text()
  // link previews (the same picture as the isle's page in the app), unless the page has its own
  let share = ''
  if (isle.visibility !== 'private' && !/<meta[^>]+property=["']?og:image["'\s>]/i.test(html)) {
    const app = appOrigin(request, env)
    share = isleShareTags({
      title: isle.title,
      description: isle.description,
      owner: isle.owner_handle,
      url: `${config.origin}/${isle.id}${config.version ? `?v=${encodeURIComponent(config.version)}` : ''}`,
      image: old ? `${app}/api/isles/${isle.id}/shot?og&of=${isle.version}&v=${isle.version}s${isle.squashes}` : `${app}/api/isles/${isle.id}/shot?og&v=${shotTag(isle)}`,
    }).tags
  }
  return new Response(injectBridge(html, config, preload, share), {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': cache, ...SECURITY_HEADERS },
  })
}
