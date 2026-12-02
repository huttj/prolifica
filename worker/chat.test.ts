import { beforeEach, describe, expect, it } from 'vitest'
import { Db, type UserRow } from './db'
import { handleMcp } from './mcp'
import { Store } from './store'
import { testEnv } from './testenv'

const APP = 'https://prolifica.app'
let env: Env
let alice: UserRow
let isle: string
const as = (user: UserRow) => new Store(env, new Request(`${APP}/api/x`), user)

beforeEach(async () => {
  env = testEnv()
  const db = new Db(env.DB)
  alice = await db.ensureUser('alice@test.invalid')
  await db.updateProfile(alice.id, { handle: 'alice' })
  alice = (await db.userById(alice.id))!
  isle = (await as(alice).publishIsle({ html: '<div data-pid="story-716245"><b>716245</b><button>Do it</button></div>', title: 'Work', visibility: 'private' })).isle.id
})

const anchor = { selector: '[data-pid="story-716245"]', label: '716245', kind: 'card', text: '716245 Do it' }

describe('comments from the page (prolifica.chat)', () => {
  it('makes one comment for the same text within a short time, and agents see via: page', async () => {
    const s = as(alice)
    const a = await s.comment(isle, ' Move ADO 716245 to Ready for QA ', { anchor, via: 'page' })
    expect(a).toMatchObject({ via: 'page', body: 'Move ADO 716245 to Ready for QA', anchorKey: anchor.selector })
    expect(a.duplicate).toBeUndefined()
    const b = await s.comment(isle, 'Move ADO 716245 to Ready for QA', { anchor, via: 'page' })
    expect(b).toMatchObject({ id: a.id, duplicate: true })
    // a typed comment with the same text is a comment of its own
    const typed = await s.comment(isle, 'Move ADO 716245 to Ready for QA', { anchor })
    expect(typed.id).not.toBe(a.id)
    expect(typed.via).toBeUndefined()

    const res = await handleMcp(new Request(`${APP}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'comments', arguments: { isle, layer: 'everyone' } } }) }), env, alice.id)
    const raw = await res.text()
    const body = JSON.parse(raw.startsWith('{') ? raw : raw.slice(raw.indexOf('{')))
    const out = JSON.parse(body.result.content[0].text)
    expect(out.comments).toHaveLength(2)
    expect(out.comments[0]).toMatchObject({ via: 'page', body: 'Move ADO 716245 to Ready for QA', on: { selector: anchor.selector, label: '716245', kind: 'card' } })
    expect(out.comments[1].via).toBeUndefined()
  })

  it('makes a page comment on the whole isle when there is no piece, never as a reply', async () => {
    const s = as(alice)
    const first = await s.comment(isle, 'Typed', {})
    const c = await s.comment(isle, 'Refresh the deploy data', { via: 'page', replyTo: first.id })
    expect(c).toMatchObject({ anchorKey: '', anchor: null, parentId: null, via: 'page' })
  })
})
