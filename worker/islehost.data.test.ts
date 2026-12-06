import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it } from 'vitest'
import { signIsle } from './auth'
import { handleIslesHost } from './islehost'

// D1 over node:sqlite with every migration applied, so the real SQL of the routes runs
function d1(db: DatabaseSync) {
  return {
    prepare(sql: string) {
      let args: unknown[] = []
      const st = {
        bind(...a: unknown[]) { args = a; return st },
        async first<T>() { return (db.prepare(sql).get(...(args as never[])) ?? null) as T | null },
        async all<T>() { return { results: db.prepare(sql).all(...(args as never[])) as T[] } },
        async run() { db.prepare(sql).run(...(args as never[])); return {} },
      }
      return st
    },
  }
}

const hashOf = (c: string) => c.repeat(64)
const ISLES = 'https://isles.example'

let db: DatabaseSync
let env: Env
let blobs: Map<string, string>

function isle(id: string, visibility: string, bindings: Record<string, string>, opts: { deleted?: boolean; version?: number } = {}) {
  db.prepare(`INSERT INTO isles (id, owner_id, title, source_blob, bindings, visibility, version, created_at, updated_at, deleted_at) VALUES (?, 'u1', ?, ?, ?, ?, ?, 1, 1, ?)`)
    .run(id, id, hashOf('0'), JSON.stringify(bindings), visibility, opts.version ?? 1, opts.deleted ? 2 : null)
  for (const [slot, did] of Object.entries(bindings)) {
    db.prepare(`INSERT INTO edges (src_kind, src_id, rel, dst_kind, dst_id, meta, created_at) VALUES ('isle', ?, 'binds', 'dataset', ?, ?, 1)`).run(id, did, JSON.stringify({ slot }))
  }
}

function dataset(id: string, blob: string, opts: { public?: boolean; deleted?: boolean; kind?: string; type?: string } = {}) {
  const type = opts.type ?? 'application/json'
  db.prepare('INSERT OR IGNORE INTO blobs (hash, size, content_type, created_at) VALUES (?, 1, ?, 1)').run(blob, type)
  db.prepare(`INSERT INTO datasets (id, owner_id, path, kind, content_type, blob, size, public, created_at, updated_at, deleted_at) VALUES (?, 'u1', ?, ?, ?, ?, 1, ?, 1, 1, ?)`)
    .run(id, `${id}.json`, opts.kind ?? 'json', type, blob, opts.public ? 1 : 0, opts.deleted ? 2 : null)
  blobs.set(`blobs/${blob}`, `bytes of ${id}`)
}

const get = (path: string, headers: Record<string, string> = {}) => handleIslesHost(new Request(`${ISLES}${path}`, { headers }), env)

beforeEach(() => {
  db = new DatabaseSync(':memory:')
  for (const f of readdirSync('migrations').filter((f) => f.endsWith('.sql')).sort()) db.exec(readFileSync(`migrations/${f}`, 'utf8'))
  db.prepare(`INSERT INTO users (id, email, handle, created_at) VALUES ('u1', 'owner@localhost', 'owner', 1)`).run()
  blobs = new Map([[`blobs/${hashOf('0')}`, '<!doctype html><html><head><title>t</title></head><body></body></html>']])
  env = {
    DB: d1(db),
    BLOBS: { get: async (k: string) => (blobs.has(k) ? { body: blobs.get(k), text: async () => blobs.get(k) } : null) },
    SITE_URL: 'https://app.example',
    ISLES_URL: ISLES,
    SIGNING_KEY: 'test-key',
  } as unknown as Env
})

describe('/d/<hash>', () => {
  it('serves bytes that a public isle binds, for good, to anyone', async () => {
    dataset('dpub', hashOf('a'))
    isle('ipub01', 'public', { rows: 'dpub' })
    const r = await get(`/d/${hashOf('a')}`)
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(r.headers.get('etag')).toBe(`"${hashOf('a')}"`)
    expect(r.headers.get('content-type')).toBe('application/json')
    expect(r.headers.get('access-control-allow-origin')).toBe('*')
    expect(r.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(await r.text()).toBe('bytes of dpub')
  })

  it('answers 304 when the browser has the hash already', async () => {
    dataset('dpub', hashOf('a'))
    isle('ipub01', 'public', { rows: 'dpub' })
    const r = await get(`/d/${hashOf('a')}`, { 'if-none-match': `"${hashOf('a')}"` })
    expect(r.status).toBe(304)
    expect(r.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(await r.text()).toBe('')
  })

  it('adds a charset to text and uses the type of the first upload', async () => {
    dataset('dcsv', hashOf('c'), { kind: 'csv', type: 'text/csv' })
    dataset('dtxt', hashOf('c'), { kind: 'text', type: 'text/plain' })
    isle('ipub01', 'public', { a: 'dtxt' })
    expect((await get(`/d/${hashOf('c')}`)).headers.get('content-type')).toBe('text/csv; charset=utf-8')
  })

  it('serves bytes of an unlisted isle and of public data', async () => {
    dataset('dunl', hashOf('b'))
    isle('iunl01', 'unlisted', { rows: 'dunl' })
    dataset('dopen', hashOf('d'), { public: true })
    expect((await get(`/d/${hashOf('b')}`)).status).toBe(200)
    expect((await get(`/d/${hashOf('d')}`)).status).toBe(200)
  })

  it('does not serve bytes that only private isles or private data have', async () => {
    dataset('dpriv', hashOf('e'))
    isle('ipriv1', 'private', { rows: 'dpriv' })
    dataset('dlone', hashOf('f'))
    expect((await get(`/d/${hashOf('e')}`)).status).toBe(404)
    expect((await get(`/d/${hashOf('f')}`)).status).toBe(404)
    // not even a 304 that would say the hash exists
    expect((await get(`/d/${hashOf('e')}`, { 'if-none-match': `"${hashOf('e')}"` })).status).toBe(404)
  })

  it('stops when the isle goes private or is deleted, or the data is deleted', async () => {
    dataset('d1', hashOf('1'))
    isle('igone1', 'public', { rows: 'd1' }, { deleted: true })
    dataset('d2', hashOf('2'), { deleted: true })
    isle('ipub02', 'public', { rows: 'd2' })
    dataset('d3', hashOf('3'))
    isle('ipub03', 'public', { rows: 'd3' })
    db.prepare(`UPDATE isles SET visibility = 'private' WHERE id = 'ipub03'`).run()
    for (const c of ['1', '2', '3']) expect((await get(`/d/${hashOf(c)}`)).status, c).toBe(404)
  })

  it('serves bytes that a private isle binds too, once a public isle binds the same bytes', async () => {
    dataset('dpriv', hashOf('a'))
    isle('ipriv1', 'private', { rows: 'dpriv' })
    dataset('dother', hashOf('a'))
    isle('ipub01', 'public', { rows: 'dother' })
    expect((await get(`/d/${hashOf('a')}`)).status).toBe(200)
  })

  it('takes only a full lowercase sha256', async () => {
    dataset('dpub', hashOf('a'))
    isle('ipub01', 'public', { rows: 'dpub' })
    expect((await get(`/d/${hashOf('a').slice(0, 16)}`)).status).toBe(404)
    expect((await get(`/d/${hashOf('A')}`)).status).toBe(404)
  })
})

describe('isle pages', () => {
  const page = async (r: Response) => {
    const html = await r.text()
    return { html, config: JSON.parse(/window\.__PROLIFICA__=(.*?)<\/script>/.exec(html)![1]!) }
  }

  it('the current version of a public isle reads and preloads its data at /d/<hash>', async () => {
    dataset('dpub', hashOf('a'))
    isle('ipub01', 'public', { rows: 'dpub' })
    const { html, config } = await page(await get('/ipub01'))
    expect(config.bindings.rows.blob).toBe(hashOf('a'))
    expect(html).toContain(`<link rel="preload" href="/d/${hashOf('a')}"`)
  })

  it('two isles with the same file name the same URL', async () => {
    dataset('dmine', hashOf('a'))
    dataset('dyours', hashOf('a'))
    isle('ione01', 'public', { rows: 'dmine' })
    isle('itwo02', 'unlisted', { records: 'dyours' })
    expect((await page(await get('/ione01'))).html).toContain(`href="/d/${hashOf('a')}"`)
    expect((await page(await get('/itwo02'))).html).toContain(`href="/d/${hashOf('a')}"`)
  })

  it('a private isle keeps its own data route with the grant', async () => {
    dataset('dpriv', hashOf('e'))
    isle('ipriv1', 'private', { rows: 'dpriv' })
    const g = await signIsle(env, 'ipriv1')
    const { html, config } = await page(await get(`/ipriv1?g=${encodeURIComponent(g)}`))
    expect(config.bindings.rows.blob).toBeUndefined()
    expect(html).not.toContain('/d/')
    expect(html).toContain('/ipriv1/data/rows?')
    const data = await get(`/ipriv1/data/rows?g=${encodeURIComponent(g)}&h=${hashOf('e').slice(0, 16)}`)
    expect(data.status).toBe(200)
    expect(data.headers.get('cache-control')).toBe('private, no-store')
  })

  it('an older version keeps its own data route', async () => {
    dataset('dold', hashOf('7'))
    dataset('dnew', hashOf('8'))
    isle('ipub01', 'public', { rows: 'dnew' }, { version: 2 })
    db.prepare(`INSERT INTO isle_versions (isle_id, version, owner_id, source_blob, bindings, created_at) VALUES ('ipub01', 1, 'u1', ?, ?, 1)`).run(hashOf('0'), JSON.stringify({ rows: 'dold' }))
    const { html, config } = await page(await get('/ipub01?v=1'))
    expect(config.bindings.rows.blob).toBeUndefined()
    expect(html).toContain('/ipub01/data/rows?v=1&#38;h=')
  })

  it('the per-isle data route still works for public isles', async () => {
    dataset('dpub', hashOf('a'))
    isle('ipub01', 'public', { rows: 'dpub' })
    const r = await get(`/ipub01/data/rows?h=${hashOf('a').slice(0, 16)}`)
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect((await get('/ipub01/data/rows', { 'if-none-match': `"${hashOf('a')}"` })).status).toBe(304)
  })
})

describe('bridge data URLs', () => {
  const source = readFileSync('public/bridge.js', 'utf8')
  type Res = { ok: boolean; status: number; text(): Promise<string> }
  function bridge(config: unknown, fetch: (url: string) => Promise<Res> = async () => ({ ok: true, status: 200, text: async () => '{}' })) {
    // a page opened on its own (not framed by the app): the bridge sets up prolifica and stops
    const win: Record<string, unknown> = { __PROLIFICA__: config, location: { hash: '' }, URLSearchParams, addEventListener() {}, requestAnimationFrame() {}, fetch }
    win.window = win
    win.parent = win
    runInNewContext(source, win)
    return win.prolifica as { dataUrl(slot: string): string; data(slot: string): Promise<unknown> }
  }
  const base = { isle: { id: 'ipub01' }, version: null, grant: null }
  const short = hashOf('a').slice(0, 16)

  it('uses /d/<blob> when the page gives the full hash', () => {
    const p = bridge({ ...base, bindings: { rows: { kind: 'json', hash: short, blob: hashOf('a') } } })
    expect(p.dataUrl('rows')).toBe(`/d/${hashOf('a')}`)
  })

  it('uses the per-isle route without it', () => {
    const p = bridge({ ...base, version: '1', grant: 'g1', bindings: { rows: { kind: 'json', hash: short } } })
    expect(p.dataUrl('rows')).toBe(`/ipub01/data/rows?v=1&g=g1&h=${short}`)
  })

  it('falls back to the per-isle route when /d/ fails', async () => {
    const asked: string[] = []
    const p = bridge({ ...base, bindings: { rows: { kind: 'json', hash: short, blob: hashOf('a') } } }, async (url) => {
      asked.push(url)
      return url.startsWith('/d/') ? { ok: false, status: 404, text: async () => '' } : { ok: true, status: 200, text: async () => '{"n":1}' }
    })
    expect(await p.data('rows')).toEqual({ n: 1 })
    expect(asked).toEqual([`/d/${hashOf('a')}`, `/ipub01/data/rows?h=${short}`])
  })
})
