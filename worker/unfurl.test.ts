import { describe, expect, it } from 'vitest'
import { testEnv } from './testenv'
import { FAILURE_TTL, normalizeUrl, parseHead, sniffImage, TEXT_TTL, UnfurlError, Unfurls, type Fetcher } from './unfurl'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

describe('normalizeUrl', () => {
  it('drops the fragment and keeps the query', () => {
    expect(normalizeUrl('https://Example.org/a?b=1#c')).toBe('https://example.org/a?b=1')
  })
  it.each([
    [null, 'Give the page'],
    ['nope', 'Not a web address'],
    ['ftp://example.org/', 'Only http and https'],
    ['javascript:alert(1)', 'Only http and https'],
    ['http://127.0.0.1/', 'Private'],
    ['http://2130706433/', 'Private'],
    ['http://[::ffff:127.0.0.1]/', 'Private'],
    ['http://10.0.0.1/', 'Private'],
    ['http://100.64.0.1/', 'Private'],
    ['http://localhost/', 'Private'],
    ['http://user:pw@example.org/', 'user name or password'],
    ['http://example.org:22/', 'usual web ports'],
  ])('refuses %s', (raw, why) => {
    expect(() => normalizeUrl(raw)).toThrow(why)
  })
})

describe('parseHead', () => {
  it('reads Open Graph tags first, in any attribute order and quoting', () => {
    const h = parseHead(
      `<head><title>Plain</title>
       <meta content="OG &amp; title" property="og:title">
       <meta property='og:description' content='Says "hi" &#8212; ok'>
       <meta property=og:site_name content=Site>
       <meta property="og:image" content="/img/a.png">
       <meta name="twitter:title" content="Tw"></head>`,
      'https://example.org/post/1',
    )
    expect(h).toEqual({ title: 'OG & title', description: 'Says "hi" — ok', site_name: 'Site', image: 'https://example.org/img/a.png', refresh: null })
  })
  it('falls back to twitter tags, then <title> and the meta description', () => {
    expect(parseHead('<meta name="twitter:image" content="https://cdn.example/x.jpg"><title> A\n  page </title><meta name="description" content="Desc">', 'https://e.org/')).toMatchObject({
      title: 'A page', description: 'Desc', image: 'https://cdn.example/x.jpg', site_name: null,
    })
  })
  it('ignores tags in scripts and comments, and images that are not http(s)', () => {
    const h = parseHead('<!-- <meta property="og:title" content="no"> --><script>"<meta property=\\"og:title\\" content=\\"no\\">"</script><meta property="og:image" content="data:image/png;base64,AAA"><title>yes</title>', 'https://e.org/')
    expect(h.title).toBe('yes')
    expect(h.image).toBeNull()
  })
  it('finds a meta refresh', () => {
    expect(parseHead('<meta http-equiv="refresh" content="0;URL=https://target.example/x">', 'https://t.co/a').refresh).toBe('https://target.example/x')
  })
})

describe('sniffImage', () => {
  it('knows raster images by their bytes, and nothing else', () => {
    expect(sniffImage(PNG)).toBe('image/png')
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(sniffImage(new TextEncoder().encode('GIF89a'))).toBe('image/gif')
    expect(sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg">'))).toBeNull()
  })
})

/** A fake web: address → response maker. Counts the fetches. */
function web(pages: Record<string, () => Response>) {
  const calls: string[] = []
  const fetcher: Fetcher = async (url, init) => {
    calls.push(url)
    expect(init.redirect).toBe('manual')
    expect(String((init.headers as Record<string, string>)['user-agent'])).not.toMatch(/@/)
    const page = pages[url]
    if (!page) throw new Error('getaddrinfo ENOTFOUND')
    return page()
  }
  return { calls, fetcher }
}

const html = (head: string, headers: Record<string, string> = {}) => () => new Response(`<!doctype html><html><head>${head}</head><body>${'x'.repeat(100)}</body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8', ...headers } })
const redirect = (to: string) => () => new Response(null, { status: 301, headers: { location: to } })
const ORIGIN = 'https://prolifica.app'

describe('Unfurls', () => {
  it('follows redirects, reads the page once, and keeps it 30 days', async () => {
    const env = testEnv()
    const { calls, fetcher } = web({
      'https://t.co/abc': redirect('https://example.org/post'),
      'https://example.org/post': html('<meta property="og:title" content="Post"><meta property="og:image" content="https://cdn.example/p.png">'),
    })
    const u = new Unfurls(env, ORIGIN, async () => true, fetcher)
    const now = 1_000_000_000_000
    const p = u.preview(await u.get('https://t.co/abc', now))
    expect(p).toEqual({
      url: 'https://t.co/abc', final_url: 'https://example.org/post', title: 'Post', description: null, site_name: 'example.org',
      image: `${ORIGIN}/api/unfurl/image?url=https%3A%2F%2Ft.co%2Fabc`, image_source: 'https://cdn.example/p.png', fetched_at: now, error: null,
    })
    await u.get('https://t.co/abc', now + TEXT_TTL - 1)
    expect(calls).toHaveLength(2)
    await u.get('https://t.co/abc', now + TEXT_TTL + 1)
    expect(calls).toHaveLength(4)
  })

  it('refuses a redirect to a private address, and more than 5 redirects', async () => {
    const env = testEnv()
    const hops: Record<string, () => Response> = { 'https://a.example/': redirect('http://169.254.169.254/latest') }
    for (let i = 0; i < 7; i++) hops[`https://loop.example/${i}`] = redirect(`https://loop.example/${i + 1}`)
    const u = new Unfurls(env, ORIGIN, async () => true, web(hops).fetcher)
    expect((await u.get('https://a.example/')).error).toBe('Private addresses are off limits')
    expect((await u.get('https://loop.example/0')).error).toBe('More than 5 redirects')
  })

  it('keeps a failure 1 day, tries once more, then keeps it 30 days', async () => {
    const env = testEnv()
    const { calls, fetcher } = web({ 'https://gone.example/': () => new Response('no', { status: 404, statusText: 'Not Found' }) })
    const u = new Unfurls(env, ORIGIN, async () => true, fetcher)
    const now = 1_000_000_000_000
    const first = await u.get('https://gone.example/', now)
    expect(first.error).toBe('The site answered 404 Not Found')
    expect(u.preview(first).image).toBeNull()
    await u.get('https://gone.example/', now + FAILURE_TTL - 1)
    expect(calls).toHaveLength(1)
    const second = await u.get('https://gone.example/', now + FAILURE_TTL + 1)
    expect(second.failures).toBe(2)
    expect(calls).toHaveLength(2)
    await u.get('https://gone.example/', now + FAILURE_TTL + 1 + TEXT_TTL - 1)
    expect(calls).toHaveLength(2)
  })

  it('keeps a good preview through a failed refresh', async () => {
    const env = testEnv()
    let up = true
    const u = new Unfurls(env, ORIGIN, async () => true, web({ 'https://e.example/': () => (up ? html('<title>Kept</title>')() : new Response('', { status: 500 })) }).fetcher)
    const now = 1_000_000_000_000
    await u.get('https://e.example/', now)
    up = false
    const row = await u.get('https://e.example/', now + TEXT_TTL + 1)
    expect(row.title).toBe('Kept')
    expect(row.error).toBeNull()
  })

  it('stops reading at the end of the head', async () => {
    const env = testEnv()
    let pulled = 0
    const body = new ReadableStream({
      pull(c) {
        pulled++
        c.enqueue(new TextEncoder().encode(pulled === 1 ? '<html><head><title>Big</title></head><body>' : 'x'.repeat(64 * 1024)))
        if (pulled > 100) c.close()
      },
    })
    const u = new Unfurls(env, ORIGIN, async () => true, web({ 'https://big.example/': () => new Response(body, { headers: { 'content-type': 'text/html' } }) }).fetcher)
    expect((await u.get('https://big.example/')).title).toBe('Big')
    expect(pulled).toBeLessThan(4)
  })

  it('copies the image once to R2, and refuses what is not a raster image', async () => {
    const env = testEnv()
    const { calls, fetcher } = web({
      'https://e.example/a': html('<meta property="og:image" content="/a.png">'),
      'https://e.example/a.png': () => new Response(PNG, { headers: { 'content-type': 'application/octet-stream' } }),
      'https://e.example/b': html('<meta property="og:image" content="/b.svg">'),
      'https://e.example/b.svg': () => new Response('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', { headers: { 'content-type': 'image/svg+xml' } }),
    })
    const u = new Unfurls(env, ORIGIN, async () => true, fetcher)
    const img = await u.image('https://e.example/a')
    expect(img.type).toBe('image/png')
    expect(new Uint8Array(await new Response(img.body).arrayBuffer())).toEqual(PNG)
    const again = await u.image('https://e.example/a')
    expect(new Uint8Array(await new Response(again.body).arrayBuffer())).toEqual(PNG)
    expect(calls.filter((c) => c.endsWith('.png'))).toHaveLength(1)
    await expect(u.image('https://e.example/b')).rejects.toThrow('Not a PNG')
    // a failed image is not offered in the preview, and is not fetched again within a day
    expect(u.preview((await u.get('https://e.example/b'))).image).toBeNull()
    await expect(u.image('https://e.example/b')).rejects.toBeInstanceOf(UnfurlError)
    expect(calls.filter((c) => c.endsWith('.svg'))).toHaveLength(1)
  })

  it('refuses new fetches over the rate limit, but gives kept previews', async () => {
    const env = testEnv()
    let allowed = true
    const u = new Unfurls(env, ORIGIN, async () => allowed, web({ 'https://e.example/': html('<title>T</title>'), 'https://f.example/': html('<title>F</title>') }).fetcher)
    await u.get('https://e.example/')
    allowed = false
    expect((await u.get('https://e.example/')).title).toBe('T')
    await expect(u.get('https://f.example/')).rejects.toMatchObject({ status: 429 })
  })

  it('does not count the image of a page that was read against the limit', async () => {
    const env = testEnv()
    let allowed = true
    const u = new Unfurls(env, ORIGIN, async () => allowed, web({
      'https://e.example/a': html('<meta property="og:image" content="/a.png">'),
      'https://e.example/a.png': () => new Response(PNG),
    }).fetcher)
    await u.get('https://e.example/a')
    allowed = false
    expect((await u.image('https://e.example/a')).type).toBe('image/png')
    await expect(u.image('https://e.example/new')).rejects.toMatchObject({ status: 429 })
  })

  it('treats a direct image link as its own image', async () => {
    const env = testEnv()
    const u = new Unfurls(env, ORIGIN, async () => true, web({ 'https://e.example/pic.jpg': () => new Response(PNG, { headers: { 'content-type': 'image/jpeg' } }) }).fetcher)
    expect(await u.get('https://e.example/pic.jpg')).toMatchObject({ title: 'pic.jpg', image_url: 'https://e.example/pic.jpg' })
  })

  it("drops YouTube's default description, and asks oEmbed when the page has no title or image", async () => {
    const env = testEnv()
    const generic = 'Enjoy the videos and music you love, upload original content, and share it all with friends, family, and the world on YouTube.'
    const oembed = (id: string) => `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/shorts/${id}`)}`
    const { calls, fetcher } = web({
      'https://youtube.com/shorts/ok': redirect('https://www.youtube.com/shorts/ok'),
      'https://www.youtube.com/shorts/ok': html(`<meta property="og:title" content="unlimited basil"><meta property="og:image" content="https://i.ytimg.com/vi/ok/hq.jpg"><meta property="og:description" content="${generic}">`),
      'https://www.youtube.com/shorts/bare': html(`<title>- YouTube</title><meta name="description" content="${generic}">`),
      [oembed('bare')]: () => Response.json({ title: 'Real &amp; title', thumbnail_url: 'https://i.ytimg.com/vi/bare/hq2.jpg' }),
      'https://www.youtube.com/shorts/gone': html(`<title>- YouTube</title><meta name="description" content="${generic}">`),
      [oembed('gone')]: () => new Response('Not Found', { status: 404 }),
    })
    const u = new Unfurls(env, ORIGIN, async () => true, fetcher)
    expect(await u.get('https://youtube.com/shorts/ok')).toMatchObject({ title: 'unlimited basil', description: null, image_url: 'https://i.ytimg.com/vi/ok/hq.jpg' })
    expect(calls.some((c) => c.includes('oembed'))).toBe(false)
    expect(await u.get('https://www.youtube.com/shorts/bare')).toMatchObject({ title: 'Real & title', description: null, site_name: 'YouTube', image_url: 'https://i.ytimg.com/vi/bare/hq2.jpg', error: null })
    expect(await u.get('https://www.youtube.com/shorts/gone')).toMatchObject({ title: null, error: 'YouTube says this video is unavailable' })
  })
})
