import { beforeEach, describe, expect, it } from 'vitest'
import { api } from './api'
import { Db } from './db'
import { darkKey, rectsKey, shotKey } from './shots'
import { Store } from './store'
import { testCtx, testEnv } from './testenv'

const APP = 'https://prolifica.app'
let env: Env
let id: string

const get = (path: string) => api.fetch(new Request(`${APP}${path}`), env, testCtx) as Promise<Response>

beforeEach(async () => {
  env = testEnv()
  const db = new Db(env.DB)
  const alice = await db.ensureUser('alice@test.invalid')
  const s = new Store(env, new Request(`${APP}/api/x`), alice)
  id = (await s.publishIsle({ html: '<p>hi</p>', title: 'Hi', visibility: 'public' })).isle.id
  // a shot of version 1 exists, and a retake was claimed just now (so the test opens no browser)
  await env.DB.prepare('UPDATE isles SET shot_version = 1, shot_at = ? WHERE id = ?').bind(Date.now(), id).run()
  await env.BLOBS.put(shotKey(id, 1), 'light')
  await env.BLOBS.put(rectsKey(id, 1), '{"width":1280,"height":800,"rects":{}}')
})

describe('GET /api/isles/:id/shot?dark', () => {
  it('gives the light picture for a short time until the dark one exists', async () => {
    const res = await get(`/api/isles/${id}/shot?v=1&dark`)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('light')
    expect(res.headers.get('cache-control')).toBe('public, max-age=60')
  })

  it('gives the dark picture, cached for good, when it exists', async () => {
    await env.BLOBS.put(darkKey(id, 1), 'dark')
    const res = await get(`/api/isles/${id}/shot?v=1&dark`)
    expect(await res.text()).toBe('dark')
    expect(res.headers.get('content-type')).toBe('image/webp')
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    // the light picture and the rects do not change
    expect(await (await get(`/api/isles/${id}/shot?v=1`)).text()).toBe('light')
    expect(await (await get(`/api/isles/${id}/shot?v=1&dark&rects=1`)).json()).toMatchObject({ width: 1280 })
  })
})
