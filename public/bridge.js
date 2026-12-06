/*
 * The Prolifica bridge, injected into every isle.
 *
 *   prolifica.data(slot)     the data bound to a slot: csv -> rows, json -> value, text -> string, image -> URL
 *   prolifica.dataUrl(slot)  its raw URL
 *   prolifica.bindings       {slot: {id, path, kind, contentType, hash, blob}}; blob (the full hash) only when the
 *                            data is at /d/<blob>, the one URL for those bytes in every isle (public and unlisted isles)
 *
 *   prolifica.onState({ get, set })  for isles with views (tabs, filters, a selected item): get()
 *                            returns something JSON-able that says what's showing, set(it) shows it
 *                            again. A mark remembers it, so a comment can bring its piece back.
 *
 *   prolifica.chat(text, { on })  a request for an agent, from a button ("Do it"): the app makes a comment
 *                            on the isle at once, by the viewer, with the text. It goes on the element in
 *                            `on`, else on the piece around the last click (its nearest [data-pid] outside
 *                            the button), else on the whole isle. Resolves { via: 'comment', id, duplicate }.
 *                            Agents read it with the MCP comments() tool (via: 'page'). Call it from a click:
 *                            it fails when the viewer did not just click or press a key in the page, is not
 *                            signed in (the app then asks them to sign in), the text is empty or over 4000
 *                            characters, or after 10 calls in 10 seconds. The same text again within 10
 *                            seconds makes no second comment (duplicate: true). Codinger puts in its own chat,
 *                            which sends the text to the session beside the page ({ via: 'chat' }).
 *   prolifica.canChat        true when prolifica.chat can work: the app frames the isle
 *
 * When the isle is framed by the app it also talks to it over postMessage: element picking
 * (for stars, reactions and comments on one element), pins for the marks already there, and
 * focusing one element: restoring the view it was marked in, then scrolling to it and ringing it.
 */
;(() => {
  const P = window.__PROLIFICA__ || {}
  const bindings = P.bindings || {}
  const memo = new Map()

  function dataUrl(slot) {
    if (!(slot in bindings)) throw new Error(`prolifica: this isle has no slot "${slot}" (slots: ${Object.keys(bindings).join(', ') || 'none'})`)
    // the same bytes in another isle have the same URL, so the browser downloads them once (and matches the page's preload)
    if (bindings[slot] && bindings[slot].blob) return `/d/${bindings[slot].blob}`
    return isleDataUrl(slot)
  }

  function isleDataUrl(slot) {
    const q = new URLSearchParams()
    if (P.version) q.set('v', P.version)
    if (P.grant) q.set('g', P.grant)
    // naming the content lets the browser keep it for good (and matches the page's preload)
    if (bindings[slot] && bindings[slot].hash) q.set('h', bindings[slot].hash)
    const qs = q.toString()
    return `/${P.isle.id}/data/${encodeURIComponent(slot)}${qs ? '?' + qs : ''}`
  }

  function parseCsv(text) {
    const rows = []
    let row = [], field = '', quoted = false
    text = text.replace(/^﻿/, '')
    const delim = text.split('\n', 1)[0].includes('\t') && !text.split('\n', 1)[0].includes(',') ? '\t' : ','
    for (let i = 0; i < text.length; i++) {
      const c = text[i]
      if (quoted) {
        if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++ } else quoted = false }
        else field += c
      } else if (c === '"' && field === '') quoted = true
      else if (c === delim) { row.push(field); field = '' }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++
        row.push(field); field = ''; rows.push(row); row = []
      } else field += c
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row) }
    const clean = rows.filter((r) => !(r.length === 1 && r[0] === ''))
    const header = clean.shift() || []
    const num = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/
    return clean.map((r) => {
      const o = {}
      header.forEach((h, i) => {
        const v = r[i] ?? ''
        o[h] = v !== '' && num.test(v.trim()) ? Number(v) : v
      })
      return o
    })
  }

  async function data(slot, opts = {}) {
    const b = bindings[slot]
    if (b === null) throw new Error(`prolifica: the data in slot "${slot}" was deleted`)
    const url = dataUrl(slot)
    const as = opts.as || (b && b.kind)
    if (as === 'image' || as === 'binary' || as === 'url') return url
    const key = `${slot}:${as}`
    if (!memo.has(key)) {
      memo.set(key, fetch(url).then((r) => (r.ok || url === isleDataUrl(slot) ? r : fetch(isleDataUrl(slot)))).then(async (r) => {
        if (!r.ok) throw new Error(`prolifica: could not load slot "${slot}" (${r.status})`)
        const text = await r.text()
        if (as === 'csv') return parseCsv(text)
        if (as === 'json') return JSON.parse(text)
        return text
      }))
    }
    return memo.get(key)
  }

  let stateApi = null
  function onState(api) {
    stateApi = api && typeof api.get === 'function' && typeof api.set === 'function' ? api : null
  }

  window.prolifica = { isle: P.isle, slots: P.slots || {}, bindings, data, dataUrl, parseCsv, onState }

  // ---- talking to the app ----

  const framed = window.parent !== window && !!P.app
  const send = (msg) => window.parent.postMessage({ prolifica: 1, ...msg }, P.app)
  window.prolifica.chat = chat
  window.prolifica.canChat = framed

  function whenReady(fn) {
    if (document.readyState === 'complete') setTimeout(fn, 50)
    else addEventListener('load', () => setTimeout(fn, 50))
  }

  // UI the bridge draws lives in one fixed layer and is skipped by picking
  let layer = null
  function ui() {
    if (layer && layer.isConnected) return layer
    layer = document.createElement('div')
    layer.setAttribute('data-prolifica-ui', '')
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646'
    const style = document.createElement('style')
    style.textContent = `
      [data-prolifica-ui] *{box-sizing:border-box;font:500 11px/1 ui-sans-serif,system-ui,-apple-system,sans-serif}
      [data-prolifica-ui] .pf-box{position:fixed;border:2px solid #0e9f8e;border-radius:4px;background:rgba(14,159,142,.08);transition:left .12s,top .12s,width .12s,height .12s,opacity .12s}
      [data-prolifica-ui] .pf-box.faint{opacity:.35}
      [data-prolifica-ui] .pf-tag{position:fixed;background:#0e9f8e;color:#fff;padding:4px 7px;border-radius:5px;white-space:nowrap;max-width:min(560px,calc(100vw - 8px));overflow:hidden;text-overflow:ellipsis}
      ::highlight(pf-word){background-color:rgba(14,159,142,.25)}
      ::highlight(pf-marked){background-color:rgba(14,159,142,.12)}
      ::highlight(pf-focus){background-color:rgba(14,159,142,.3)}
      [data-prolifica-ui] .pf-hint{position:fixed;left:50%;bottom:14px;transform:translateX(-50%);background:#10201f;color:#fff;padding:8px 12px;border-radius:999px;box-shadow:0 4px 18px rgba(0,0,0,.25)}
      [data-prolifica-ui] .pf-pin{position:fixed;pointer-events:auto;cursor:pointer;display:flex;gap:4px;align-items:center;background:#fff;color:#123;border:1px solid rgba(0,0,0,.12);box-shadow:0 2px 8px rgba(0,0,0,.15);border-radius:999px;padding:3px 7px;white-space:nowrap;transform:translateY(-50%)}
      [data-prolifica-ui] .pf-pin:hover{border-color:#0e9f8e}
      [data-prolifica-ui] .pf-pin.mine{background:#e8faf6}
      [data-prolifica-ui] .pf-focus{position:fixed;border-radius:6px;box-shadow:0 0 0 3px #0e9f8e,0 0 0 9999px rgba(8,20,20,.55);transition:all .2s}
      [data-prolifica-ui] .pf-focus.text{border-radius:3px}
      [data-prolifica-ui] .pf-focus.ring{box-shadow:0 0 0 3px #0e9f8e,0 0 0 8px rgba(14,159,142,.22);animation:pf-pulse 1.6s ease-out 2}
      @keyframes pf-pulse{0%{box-shadow:0 0 0 3px #0e9f8e,0 0 0 0 rgba(14,159,142,.45)}100%{box-shadow:0 0 0 3px #0e9f8e,0 0 0 14px rgba(14,159,142,0)}}
    `
    layer.appendChild(style)
    document.documentElement.appendChild(layer)
    return layer
  }
  const isOurs = (el) => !!(el && el.closest && el.closest('[data-prolifica-ui]'))

  // ---- stable selectors ----

  const cssEscape = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/[^\w-]/g, '\\$&'))
  const unique = (sel) => { try { return document.querySelectorAll(sel).length === 1 } catch { return false } }

  function selectorFor(el) {
    const parts = []
    let cur = el
    while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
      const pid = cur.getAttribute('data-pid')
      if (pid) { parts.unshift(`[data-pid="${pid.replace(/"/g, '\\"')}"]`); break }
      if (cur.id && !/\d{3,}|^[a-f0-9-]{16,}$/i.test(cur.id) && unique(`#${cssEscape(cur.id)}`)) { parts.unshift(`#${cssEscape(cur.id)}`); break }
      if (cur === document.body) { parts.unshift('body'); break }
      const tag = cur.localName
      let nth = 1
      for (let sib = cur.previousElementSibling; sib; sib = sib.previousElementSibling) if (sib.localName === tag) nth++
      let more = false
      for (let sib = cur.nextElementSibling; sib; sib = sib.nextElementSibling) if (sib.localName === tag) { more = true; break }
      parts.unshift(nth > 1 || more ? `${tag}:nth-of-type(${nth})` : tag)
      cur = cur.parentElement
    }
    return parts.join(' > ')
  }

  // ---- what a piece is, and what is in it ----

  const clip = (s, n) => ((s = String(s || '').replace(/\s+/g, ' ').trim()).length > n ? s.slice(0, n - 1) + '…' : s)
  const at = (n) => (n && n.nodeType === 1 ? n : n && n.parentElement)
  const textOf = (el) => (el instanceof HTMLElement ? el.innerText : el.textContent) || ''
  // A block of text (a paragraph, a heading, an item, a cell) is a piece of its own, also inside a larger piece:
  // the pointer on a paragraph picks the paragraph, not the whole section around it.
  const TEXT = 'p,h1,h2,h3,h4,h5,h6,li,dt,dd,blockquote,pre,figcaption,caption,td,th'
  const NAMED = '[data-pid],[aria-label],[data-label]'
  const INNER = `${NAMED},${TEXT}`
  const SHAPE = 'rect,circle,ellipse,path,polygon,polyline,line,img,canvas,video'
  const CONTROL = 'a,button,input,select,textarea,label,summary,option,[contenteditable],[role=button],[role=link],[role=tab],[role=checkbox],[role=slider]'
  const KINDS = {
    p: ['paragraph', 'paragraphs'], blockquote: ['quote', 'quotes'], li: ['item', 'items'], dt: ['term', 'terms'], dd: ['definition', 'definitions'],
    pre: ['code block', 'code blocks'], figcaption: ['caption', 'captions'], caption: ['caption', 'captions'], td: ['cell', 'cells'], th: ['header', 'headers'],
    h: ['heading', 'headings'], img: ['image', 'images'], svg: ['graphic', 'graphics'], canvas: ['chart', 'charts'], video: ['video', 'videos'],
    table: ['table', 'tables'], ul: ['list', 'lists'], ol: ['list', 'lists'], tr: ['row', 'rows'], figure: ['figure', 'figures'],
    button: ['button', 'buttons'], a: ['link', 'links'], input: ['field', 'fields'], select: ['field', 'fields'], textarea: ['field', 'fields'],
  }
  const kindKey = (el) => (/^h[1-6]$/.test(el.localName) ? 'h' : el.localName)

  const clear = (c) => c === 'transparent' || /^rgba\(.*,\s*0\)$/.test(c)
  const fillBehind = (e) => {
    for (let p = e.parentElement; p; p = p.parentElement) { const c = getComputedStyle(p).backgroundColor; if (!clear(c)) return c }
    return 'rgb(255, 255, 255)'
  }
  // A card: a block with an outline all round, a fill of its own or a shadow, narrower than the page.
  function isCard(e) {
    if (!(e instanceof HTMLElement)) return false
    const cs = getComputedStyle(e)
    if (cs.display === 'inline' || cs.display === 'contents' || e.getBoundingClientRect().width >= document.documentElement.clientWidth - 8) return false
    const outline = ['Top', 'Right', 'Bottom', 'Left'].every((d) => parseFloat(cs[`border${d}Width`]) > 0 && cs[`border${d}Style`] !== 'none' && !clear(cs[`border${d}Color`]))
    return outline || cs.boxShadow !== 'none' || (!clear(cs.backgroundColor) && cs.backgroundColor !== fillBehind(e))
  }

  function kindOf(el) {
    const k = KINDS[kindKey(el)]
    if (k) return k[0]
    if (el instanceof SVGElement) return 'shape'
    if (isCard(el)) return 'card'
    // an element with only text in it (a title, a byline) is text; one with parts is a section
    return !el.querySelector(`${INNER},${PARTS},div`) && textOf(el).trim() ? 'text' : 'section'
  }

  // What a piece says: its own label, else the first line of its text (for a card, its title).
  function labelFor(el) {
    const own = el.getAttribute('data-label') || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') ||
      (el instanceof SVGElement && el.querySelector(':scope > title') ? el.querySelector(':scope > title').textContent : '')
    if (own && own.trim()) return clip(own, 100)
    const line = textOf(el).split('\n').map((s) => s.trim()).find(Boolean)
    if (line) return clip(line, 100)
    const pid = el.getAttribute('data-pid')
    return pid ? pid.replace(/[-_]+/g, ' ') : el.localName
  }

  // The parts in a piece, counted by kind in the order they come: "1 heading, 2 quotes, 1 paragraph, 2 items".
  // A part inside another part (a paragraph in a quote, a cell in a table) counts in that part only.
  const PARTS = `${TEXT},img,svg,canvas,video,table`
  function containsOf(el) {
    if (el.matches('p,h1,h2,h3,h4,h5,h6,dt,dd,pre,figcaption,caption,td,th')) return ''
    const counts = new Map()
    for (const e of el.querySelectorAll(PARTS)) {
      const up = e.parentElement && e.parentElement.closest(PARTS)
      if (up && up !== el && el.contains(up)) continue
      if (!shown(e)) continue
      if (e.localName === 'svg' || e.localName === 'img') { const r = e.getBoundingClientRect(); if (r.width < 32 && r.height < 32) continue }
      const k = kindKey(e)
      counts.set(k, (counts.get(k) || 0) + 1)
    }
    // one part alone (the paragraph of a quote) says nothing the piece does not
    if ([...counts.values()].reduce((a, b) => a + b, 0) < 2) return ''
    return [...counts].slice(0, 6).map(([k, n]) => `${n} ${KINDS[k][n === 1 ? 0 : 1]}`).join(', ')
  }

  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1)
  // The words on the pick's tag: what the piece is, what it says, and what is in it.
  function tagFor(el) {
    const contains = containsOf(el)
    return `${cap(kindOf(el))} · ${labelFor(el)}${contains ? ` — ${contains}` : ''}`
  }

  function anchorFor(el) {
    const a = { selector: selectorFor(el), label: labelFor(el), kind: kindOf(el), tag: el.localName, text: clip(textOf(el), 300), state: viewState() }
    const contains = containsOf(el)
    if (contains) a.contains = contains
    return a
  }

  // A run of text: the quote and which occurrence of it, inside the nearest named piece (else the page),
  // with the text of the block around it, so a reader of the comment sees what it was in.
  const rootOf = (r) => (at(r.commonAncestorContainer).closest('[data-pid]')) || document.body
  function anchorForRange(r) {
    const common = at(r.commonAncestorContainer)
    const root = rootOf(r)
    const block = common.closest(TEXT) || common
    const quote = clip(r.toString(), 1000)
    return {
      selector: root === document.body ? 'body' : selectorFor(root),
      label: root === document.body ? clip(document.title, 100) : labelFor(root),
      kind: 'text',
      tag: block.localName,
      text: clip(textOf(block), 300),
      quote: { text: quote, nth: occurrenceOf(r, root) },
      state: viewState(),
    }
  }

  // ---- runs of text: a quote and its occurrence, found again in the visible text of a root ----
  // (after Marginer's anchoring, as Codinger uses it). The flat text is what the reader sees: the edge
  // of a block or a <br> is a line break in it. Matching is tolerant of whitespace.

  const NON_TEXT = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'IFRAME', 'OBJECT'])
  const INLINE = new Set(['inline', 'inline-block', 'inline-flex', 'inline-grid', 'contents', 'ruby', 'inline-table'])
  function textIndex(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(n) {
        const el = n.nodeType === 1 ? n : n.parentElement
        if (!el || NON_TEXT.has(el.tagName) || isOurs(el)) return NodeFilter.FILTER_REJECT
        return NodeFilter.FILTER_ACCEPT
      },
    })
    const blocks = new Map()
    const isBlock = (el) => {
      let b = blocks.get(el)
      if (b === undefined) { b = el.tagName === 'BR' || !INLINE.has(getComputedStyle(el).display); blocks.set(el, b) }
      return b
    }
    const blockOf = (t) => { for (let e = t.parentElement; e && e !== root; e = e.parentElement) if (isBlock(e)) return e; return null }
    const nodes = []
    let text = '', n, pending = false, prev
    while ((n = walker.nextNode())) {
      if (n.nodeType === 1) { if (isBlock(n)) pending = true; continue }
      if (!n.data) continue
      const block = blockOf(n)
      if (text.length && (pending || block !== prev)) text += '\n'
      pending = false
      prev = block
      const start = text.length
      text += n.data
      nodes.push({ node: n, start, end: text.length })
    }
    return { text, nodes }
  }
  function pointAt(idx, offset) {
    for (const e of idx.nodes) if (offset >= e.start && offset <= e.end) return { node: e.node, offset: offset - e.start }
    const last = idx.nodes[idx.nodes.length - 1]
    return last ? { node: last.node, offset: last.node.data.length } : null
  }
  function flatAt(idx, node, offset) {
    if (node.nodeType === 3) { const e = idx.nodes.find((x) => x.node === node); return e ? e.start + offset : null }
    const pt = document.createRange()
    try { pt.setStart(node, offset); pt.collapse(true) } catch { return null }
    let before = null
    for (const e of idx.nodes) {
      const end = document.createRange(); end.setStart(e.node, e.node.data.length)
      if (pt.compareBoundaryPoints(Range.START_TO_START, end) >= 0) { before = e.end; continue }
      return e.start
    }
    return before ?? 0
  }
  function occurrences(text, exact) {
    const pattern = String(exact || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    if (!pattern) return []
    const re = new RegExp(pattern, 'g'), out = []
    let m
    while ((m = re.exec(text))) { out.push({ start: m.index, end: m.index + m[0].length }); re.lastIndex = m.index + 1 }
    return out
  }
  // Which occurrence (from 1) of its own text a range is, in root.
  function occurrenceOf(range, root) {
    const idx = textIndex(root)
    const s = flatAt(idx, range.startContainer, range.startOffset), e = flatAt(idx, range.endContainer, range.endOffset)
    if (s == null || e == null || e <= s) return 1
    const k = occurrences(idx.text, idx.text.slice(s, e)).findIndex((o) => o.start === s)
    return k >= 0 ? k + 1 : 1
  }
  // The nth occurrence of a quote in root, as a live range; the last one when there are fewer now.
  function quoteRange(exact, nth, root) {
    if (!exact || !root) return null
    const idx = textIndex(root)
    const occ = occurrences(idx.text, exact)
    if (!occ.length) return null
    const hit = occ[Math.min(Math.max(1, nth || 1), occ.length) - 1]
    const a = pointAt(idx, hit.start), b = pointAt(idx, hit.end)
    if (!a || !b) return null
    const r = document.createRange()
    r.setStart(a.node, a.offset)
    r.setEnd(b.node, b.offset)
    return r
  }
  const rangeBox = (r) => {
    const rs = [...r.getClientRects()].filter((q) => q.width || q.height)
    if (!rs.length) return r.getBoundingClientRect()
    const left = Math.min(...rs.map((q) => q.left)), top = Math.min(...rs.map((q) => q.top))
    return new DOMRect(left, top, Math.max(...rs.map((q) => q.right)) - left, Math.max(...rs.map((q) => q.bottom)) - top)
  }
  const highlight = (name, r) => {
    if (!('highlights' in CSS)) return
    if (r) CSS.highlights.set(name, new Highlight(r)); else CSS.highlights.delete(name)
  }

  // ---- the view a piece was marked in, and getting back to it ----

  // the last few things clicked or changed, in case nothing better says how this view was reached
  let trail = []
  const STEPS = 'button,a,summary,label,select,input,[role=tab],[role=button],[role=option],[role=menuitem],[data-pid],[onclick]'
  function remember(e) {
    if (picking || performance.now() < quietUntil || isOurs(e.target) || !e.isTrusted) return
    const el = (e.target.closest && e.target.closest(STEPS)) || e.target
    if (!el || el === document.body || el === document.documentElement) return
    const sel = selectorFor(el)
    const step = e.type === 'change' && 'value' in el && el.type !== 'checkbox' && el.type !== 'radio' ? { sel, value: String(el.value).slice(0, 200) } : { sel }
    const last = trail[trail.length - 1]
    if (last && last.sel === sel && (step.value !== undefined || last.value === undefined)) trail[trail.length - 1] = step
    else trail.push(step)
    if (trail.length > 8) trail = trail.slice(-8)
  }

  function viewState() {
    const out = {}
    if (location.hash && !/^#focus=/.test(location.hash)) out.hash = location.hash.slice(0, 500)
    if (stateApi) {
      try {
        const v = stateApi.get()
        if (v !== undefined && JSON.stringify(v).length <= 3000) out.app = v
      } catch {}
    }
    if (trail.length) out.trail = trail.slice()
    return Object.keys(out).length ? out : undefined
  }

  // checkVisibility also sees content folded away by content-visibility (a closed <details>, for one)
  const shown = (el) =>
    !!el && el.isConnected &&
    (el.checkVisibility ? el.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true }) : el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden')

  function waitFor(selector, ms) {
    return new Promise((done) => {
      const t0 = performance.now()
      const tick = () => {
        const el = find(selector)
        if (shown(el)) return done(el)
        if (performance.now() - t0 > ms) return done(null)
        requestAnimationFrame(tick)
      }
      tick()
    })
  }

  function openDetails(el) {
    for (let d = el && el.closest && el.closest('details:not([open])'); d; d = d.parentElement && d.parentElement.closest('details:not([open])')) d.open = true
  }

  /** Find the piece, putting the isle back the way it was when the piece was marked if it isn't showing. */
  async function reveal(selector, state) {
    let el = find(selector)
    if (shown(el)) return el
    if (el) { openDetails(el); if (shown(el)) return el }
    if (!state) return el
    if (state.app !== undefined && stateApi) {
      try { await stateApi.set(state.app) } catch {}
      if ((el = await waitFor(selector, 1500))) return el
    }
    if (state.hash && location.hash !== state.hash) {
      location.hash = state.hash
      if ((el = await waitFor(selector, 1500))) return el
    }
    for (const step of state.trail || []) {
      const t = find(step.sel)
      if (!t) continue
      if (step.value !== undefined && 'value' in t) {
        t.value = step.value
        t.dispatchEvent(new Event('input', { bubbles: true }))
        t.dispatchEvent(new Event('change', { bubbles: true }))
      } else t.click()
      if ((el = await waitFor(selector, 500))) return el
    }
    el = find(selector)
    if (el) openDetails(el)
    return el
  }

  function snippetOf(el) {
    let html = el.outerHTML || ''
    if (html.length > 8000) html = html.slice(0, 8000) + '<!-- … -->'
    return html
  }

  function find(selector) {
    try { return document.querySelector(selector) } catch { return null }
  }

  // ---- picking ----
  //
  // As in Codinger's artifacts: the pointer picks the nearest piece around it, a block of text (a paragraph,
  // a heading, an item, a cell) or a named piece first. On a word, a click picks the word, and a drag picks
  // the words it goes over. ↑ and ↓ make the piece bigger or smaller. The page gets no presses or clicks meanwhile.

  let picking = false
  let mark = null      // the piece under the pointer
  let depth = 0        // how many steps up from it
  let whole = false    // ↑ from a word: the piece, not the word
  let target = null    // what a click picks: an element, or a range of text
  let drag = null      // the word where a drag started
  let downAt = { x: 0, y: 0 }
  let box, tag, hint, tagged = null

  function cardAround(t) {
    for (let e = t; e && e !== document.body && e !== document.documentElement; e = e.parentElement) if (isCard(e)) return e
    return null
  }
  // An element with other pieces or blocks of text in it (a section) is not a piece of its own here: its parts
  // are. A card is, for the space around its parts. ↑ reaches the sections.
  function markAt(t) {
    if (!t || t.nodeType !== 1 || isOurs(t) || t === document.documentElement || t === document.body) return null
    let el = t.closest(INNER)
    if (el && el.querySelector(INNER)) el = null
    el = el || (t.matches(SHAPE) ? t : null) || (!t.querySelector(INNER) ? t : null) || cardAround(t) || t.closest('[data-pid]') || t
    return el === document.body || el === document.documentElement ? null : el
  }
  // n steps up from el; each step is the next element around it with a box of another size
  function up(el, n) {
    let cur = el
    for (let i = 0; i < n; i++) {
      const r = cur.getBoundingClientRect()
      let next = cur.parentElement
      while (next && next !== document.body) {
        const q = next.getBoundingClientRect()
        if (Math.abs(q.width - r.width) > 1 || Math.abs(q.height - r.height) > 1) break
        next = next.parentElement
      }
      if (!next || next === document.body) return cur
      cur = next
    }
    return cur
  }

  // the text caret nearest a point, in the page's text (not in a control: a click there picks the control)
  function caretAt(x, y) {
    let c = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null
    if (!c && document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); if (p) { c = document.createRange(); c.setStart(p.offsetNode, p.offset) } }
    const n = c && c.startContainer
    if (!n || n.nodeType !== 3 || isOurs(at(n)) || at(n).closest(CONTROL)) return null
    return { n, o: c.startOffset }
  }
  const WORD = /[\p{L}\p{N}_'’-]/u
  // the word around offset o of text node n; null between words
  function wordIn(n, o) {
    const t = n.textContent || ''
    let a = o, b = o
    while (a > 0 && WORD.test(t[a - 1])) a--
    while (b < t.length && WORD.test(t[b])) b++
    if (a === b) return null
    const r = document.createRange()
    r.setStart(n, a); r.setEnd(n, b)
    return r
  }
  const hits = (r, x, y) => [...r.getClientRects()].some((q) => q.width && x >= q.left && x <= q.right && y >= q.top && y <= q.bottom)
  // the word under the pointer: the caret is the nearest one, also from the space beside a line, so the pointer must be on the word
  function wordAt(x, y, el) {
    const c = caretAt(x, y)
    const r = c && el.contains(c.n) ? wordIn(c.n, c.o) : null
    return r && hits(r, x, y) ? r : null
  }
  // a selection takes in the whole of each word it cuts at its ends
  function wholeWords(from) {
    const r = from.cloneRange(), s = r.startContainer, e = r.endContainer
    if (s.nodeType === 3) { const t = s.textContent || ''; let a = r.startOffset; if (a < t.length && WORD.test(t[a])) while (a > 0 && WORD.test(t[a - 1])) a--; r.setStart(s, a) }
    if (e.nodeType === 3) { const t = e.textContent || ''; let b = r.endOffset; if (b > 0 && WORD.test(t[b - 1])) while (b < t.length && WORD.test(t[b])) b++; r.setEnd(e, b) }
    return r
  }

  function draw() {
    if (!box) return
    if (!target) { box.style.display = tag.style.display = 'none'; highlight('pf-word', null); tagged = null; return }
    const isRange = target instanceof Range
    const r = isRange ? rangeBox(target) : target.getBoundingClientRect()
    // on a word the box stays, faint, on the piece around it; a drag shows only the selection
    const b = isRange ? (mark && !drag ? mark.getBoundingClientRect() : null) : r
    if (b) Object.assign(box.style, { left: b.left - 2 + 'px', top: b.top - 2 + 'px', width: b.width + 4 + 'px', height: b.height + 4 + 'px', display: 'block' })
    else box.style.display = 'none'
    box.classList.toggle('faint', isRange)
    highlight('pf-word', isRange && !drag ? target : null)
    if (isRange) tag.textContent = `“${clip(target.toString(), 90)}”`
    else if (tagged !== target) tag.textContent = tagFor(target)
    tagged = isRange ? null : target
    Object.assign(tag.style, { left: Math.max(4, Math.min(r.left, innerWidth - 60)) + 'px', top: (r.top > 28 ? r.top - 26 : r.bottom + 6) + 'px', display: 'block' })
  }

  function aim(x, y) {
    const m = markAt(document.elementFromPoint(x, y))
    if (m !== mark) { mark = m; depth = 0; whole = false }
    if (!mark) { target = null; return draw() }
    target = (depth === 0 && !whole && wordAt(x, y, mark)) || up(mark, depth)
    draw()
  }

  function dragTo(x, y) {
    const c = caretAt(x, y), sel = getSelection()
    if (!drag || !c || !sel) return
    const w = wordIn(c.n, c.o)
    if (drag.comparePoint(c.n, c.o) < 0) sel.setBaseAndExtent(drag.endContainer, drag.endOffset, w ? w.startContainer : c.n, w ? w.startOffset : c.o)
    else sel.setBaseAndExtent(drag.startContainer, drag.startOffset, w ? w.endContainer : c.n, w ? w.endOffset : c.o)
    if (sel.rangeCount && !sel.isCollapsed) { target = sel.getRangeAt(0).cloneRange(); draw() }
  }

  function onMove(e) {
    if (drag && e.buttons & 1) return dragTo(e.clientX, e.clientY)
    aim(e.clientX, e.clientY)
  }

  function onDown(e) {
    drag = null
    if (e.button !== 0 || isOurs(e.target)) return
    downAt = { x: e.clientX, y: e.clientY }
    const c = caretAt(e.clientX, e.clientY)
    // the page's own selection would fight the drag, so a press does not start one
    e.preventDefault()
    window.focus()
    getSelection() && getSelection().removeAllRanges()
    if (!c) return
    drag = wordIn(c.n, c.o)
    if (!drag) { drag = document.createRange(); drag.setStart(c.n, c.o) }
  }

  function onUp(e) {
    const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4
    const was = drag
    drag = null
    if (!was || !moved) return
    const sel = getSelection()
    if (sel && sel.rangeCount && !sel.isCollapsed && sel.toString().trim()) {
      const r = wholeWords(sel.getRangeAt(0))
      sel.removeAllRanges()
      pickRange(r)
    } else aim(e.clientX, e.clientY)
  }

  function onClick(e) {
    if (isOurs(e.target)) return
    e.preventDefault()
    if (e.button !== 0 || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4) return
    aim(e.clientX, e.clientY)
    if (target instanceof Range) pickRange(target)
    else if (target) pickEl(target)
  }

  // while picking, the page gets no presses or clicks
  const BLOCKED = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu']
  function block(e) {
    if (!e.isTrusted || isOurs(e.target)) return
    if (e.type === 'mousedown') onDown(e)
    else if (e.type === 'mouseup') onUp(e)
    else if (e.type === 'click') onClick(e)
    else if (e.type === 'auxclick' || e.type === 'contextmenu') e.preventDefault()
    e.stopImmediatePropagation()
  }

  // keys come here when the isle has the focus, and from the app (as a message) when the app has it
  function onKey(e) {
    if (!picking) return
    if (e.key === 'Escape') { stopPicking(); send({ t: 'pickCancel' }); return }
    if (!mark) return
    const bigger = e.key === 'ArrowUp' || e.key === '['
    const smaller = e.key === 'ArrowDown' || e.key === ']'
    if (!bigger && !smaller) return
    e.preventDefault()
    if (bigger) {
      if (target instanceof Range) whole = true
      else if (up(mark, depth + 1) !== up(mark, depth)) depth++
    } else if (depth > 0) depth--
    else whole = false
    target = depth === 0 && !whole && target instanceof Range ? target : up(mark, depth)
    draw()
  }

  function pickEl(el) {
    const r = el.getBoundingClientRect()
    send({ t: 'picked', anchor: anchorFor(el), snippet: snippetOf(el), rect: { x: r.left, y: r.top, w: r.width, h: r.height } })
    stopPicking()
  }

  function pickRange(range) {
    if (!range.toString().trim()) return
    const common = at(range.commonAncestorContainer)
    const r = rangeBox(range)
    send({ t: 'picked', anchor: anchorForRange(range), snippet: snippetOf(common.closest(TEXT) || common), rect: { x: r.left, y: r.top, w: r.width, h: r.height } })
    stopPicking()
  }

  // text selected in the isle before picking started is what is picked
  function selectedText() {
    const sel = getSelection()
    if (!sel || sel.isCollapsed || !sel.rangeCount || !sel.toString().trim()) return null
    const common = at(sel.getRangeAt(0).commonAncestorContainer)
    if (!common || isOurs(common) || common.closest('input,textarea,[contenteditable]')) return null
    const r = wholeWords(sel.getRangeAt(0))
    sel.removeAllRanges()
    return r
  }

  function startPicking() {
    if (picking) return
    const chosen = selectedText()
    if (chosen) { send({ t: 'picked', anchor: anchorForRange(chosen), snippet: snippetOf(at(chosen.commonAncestorContainer).closest(TEXT) || at(chosen.commonAncestorContainer)) }); return }
    picking = true
    mark = target = drag = null
    depth = 0
    whole = false
    const root = ui()
    box = document.createElement('div'); box.className = 'pf-box'; box.style.display = 'none'
    tag = document.createElement('div'); tag.className = 'pf-tag'; tag.style.display = 'none'
    hint = document.createElement('div'); hint.className = 'pf-hint'; hint.textContent = 'Click a word or a piece · drag across words · ↑ ↓ for bigger or smaller · Esc to stop'
    root.append(box, tag, hint)
    addEventListener('mousemove', onMove, true)
    addEventListener('keydown', onKey, true)
    for (const t of BLOCKED) addEventListener(t, block, true)
    document.documentElement.style.cursor = 'crosshair'
  }

  function stopPicking() {
    if (!picking) return
    picking = false
    mark = target = drag = tagged = null
    highlight('pf-word', null)
    box && box.remove(); tag && tag.remove(); hint && hint.remove()
    box = tag = hint = null
    removeEventListener('mousemove', onMove, true)
    removeEventListener('keydown', onKey, true)
    for (const t of BLOCKED) removeEventListener(t, block, true)
    document.documentElement.style.cursor = ''
    // a pick made on a mouseup is followed by its click: the page does not get that either
    quietUntil = performance.now() + 400
  }
  let quietUntil = 0
  function swallow(e) {
    if (picking || performance.now() > quietUntil || isOurs(e.target)) return
    quietUntil = 0
    e.preventDefault()
    e.stopImmediatePropagation()
  }

  // ---- pins for the marks already there ----

  // a mark's run of text, found again in its element; kept while it still holds
  function rangeIn(el, quote, had) {
    if (had && had.startContainer.isConnected && el.contains(had.startContainer) && had.toString().replace(/\s+/g, ' ').trim() === quote.text.replace(/\s+/g, ' ').trim()) return had
    return quoteRange(quote.text, quote.nth, el)
  }

  let pins = []
  function setPins(items) {
    pins.forEach((p) => p.node.remove())
    pins = []
    const root = ui()
    for (const it of items || []) {
      if (!it.selector) continue
      const node = document.createElement('div')
      node.className = 'pf-pin' + (it.mine ? ' mine' : '')
      node.textContent = it.text
      node.title = it.title || ''
      node.addEventListener('click', (e) => { e.stopPropagation(); send({ t: 'open', key: it.key || it.selector }) })
      root.appendChild(node)
      pins.push({ node, selector: it.selector, quote: it.quote && it.quote.text ? it.quote : null, range: null })
    }
    placePins()
  }
  function placePins() {
    const marked = []
    for (const p of pins) {
      const el = find(p.selector)
      // a quote not found is looked for again at most every 2 seconds: the search reads the whole element
      if (el && p.quote && (p.range || !p.missed || performance.now() - p.missed > 2000)) {
        p.range = rangeIn(el, p.quote, p.range)
        p.missed = p.range ? 0 : performance.now()
      }
      if (!el || (p.quote && !p.range)) { p.node.style.display = 'none'; continue }
      if (p.range) marked.push(p.range)
      const r = el.getBoundingClientRect()
      // a pin on a run of text sits at the right edge of its element, level with the text
      const top = p.range ? rangeBox(p.range).top : r.top
      const visible = r.bottom > 0 && r.top < innerHeight && r.width + r.height > 0 && top < innerHeight
      p.node.style.display = visible ? 'flex' : 'none'
      p.node.style.right = Math.max(4, innerWidth - r.right - 6) + 'px'
      p.node.style.top = Math.max(12, top + (p.range ? 10 : 0)) + 'px'
    }
    if ('highlights' in CSS) { if (marked.length) CSS.highlights.set('pf-marked', new Highlight(...marked)); else CSS.highlights.delete('pf-marked') }
    if (focusEl) placeFocus()
    if (picking && target) draw()
  }
  addEventListener('scroll', () => requestAnimationFrame(placePins), { passive: true, capture: true })
  addEventListener('resize', () => requestAnimationFrame(placePins))

  // ---- focusing one piece ----

  let focusEl = null
  let focusRange = null
  let focusBox = null
  let focusTimer = 0
  const at4 = (b, r, pad) => Object.assign(b.style, { left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + 2 * pad + 'px', height: r.height + 2 * pad + 'px' })
  // the lines of a quote, one box each (a box round all of them would take in words that are not in it)
  function linesOf(r) {
    const lines = []
    for (const q of r.getClientRects()) {
      if (!q.width) continue
      const l = lines.find((x) => Math.abs(x.top - q.top) < 4 && Math.abs(x.bottom - q.bottom) < 4)
      if (l) { l.left = Math.min(l.left, q.left); l.right = Math.max(l.right, q.right) }
      else lines.push({ left: q.left, top: q.top, right: q.right, bottom: q.bottom })
    }
    return lines.map((l) => new DOMRect(l.left, l.top, l.right - l.left, l.bottom - l.top))
  }
  function placeFocus() {
    if (!focusEl || !focusBox) return
    if (!focusRange || focusBox.classList.contains('pf-focus')) return at4(focusBox, focusRange ? rangeBox(focusRange) : focusEl.getBoundingClientRect(), focusRange ? 2 : 4)
    const lines = linesOf(focusRange)
    while (focusBox.children.length > lines.length) focusBox.lastChild.remove()
    while (focusBox.children.length < lines.length) { const b = document.createElement('div'); b.className = 'pf-focus ring text'; focusBox.appendChild(b) }
    lines.forEach((r, i) => at4(focusBox.children[i], r, 2))
  }
  function clearFocus() {
    clearTimeout(focusTimer)
    focusBox && focusBox.remove()
    focusBox = null
    focusEl = focusRange = null
    highlight('pf-focus', null)
  }
  // mode: 'spot' dims everything else (library), 'ring' stays until clicked away, 'flash' fades.
  // With a quote, the piece is that run of text in the element.
  async function focusOn(selector, mode, state, quote) {
    clearFocus()
    if (!selector) return false
    const el = await reveal(selector, state)
    if (!el) return false
    const range = quote && quote.text ? quoteRange(quote.text, quote.nth, el) : null
    focusEl = el
    focusRange = range
    const into = range ? at(range.startContainer) : el
    into.scrollIntoView({ block: 'center', inline: 'center', behavior: mode === 'spot' ? 'instant' : 'smooth' })
    focusBox = document.createElement('div')
    // a quote in a ring has a box on each line; in a spot (which dims the rest) one box round it all
    focusBox.className = range && mode !== 'spot' ? 'pf-lines' : 'pf-focus' + (mode === 'spot' ? '' : ' ring') + (range ? ' text' : '')
    ui().appendChild(focusBox)
    highlight('pf-focus', range)
    placeFocus()
    if (mode === 'flash') focusTimer = setTimeout(clearFocus, 2200)
    return shown(el) && (!quote || !!range)
  }

  // ---- prolifica.chat: a request for an agent, made as a comment on the isle ----

  const CHAT_MAX = 4000
  const CHAT_REPEAT_MS = 10000
  const CONTROLS = 'button,a,input,select,textarea,label,summary,[role=button],[role=menuitem],[role=option],[role=tab]'
  let chatN = 0
  let chatTimes = []
  let lastClick = null
  const chatWait = new Map()
  const chatRecent = new Map()

  // The piece a request is about: the element given, else the named piece the clicked button sits in
  // (a story card, a row), else the button itself; nothing when the last click is old.
  function chatPiece(on) {
    if (on instanceof Element) return on.isConnected ? on : null
    if (!lastClick || performance.now() - lastClick.at > CHAT_REPEAT_MS || !lastClick.el.isConnected) return null
    const el = lastClick.el
    const ctl = el.closest(CONTROLS)
    const named = ctl ? ctl.parentElement && ctl.parentElement.closest('[data-pid]') : el.closest('[data-pid]')
    const piece = named || ctl || el
    return piece === document.body || piece === document.documentElement ? null : piece
  }

  async function chat(text, opts = {}) {
    const t = String(text ?? '').trim()
    if (!framed) throw new Error('prolifica.chat: only works when the Prolifica app shows the isle (see prolifica.canChat)')
    if (!t) throw new Error('prolifica.chat: the text is empty')
    if (t.length > CHAT_MAX) throw new Error(`prolifica.chat: the text is longer than ${CHAT_MAX} characters`)
    const now = performance.now()
    chatTimes = chatTimes.filter((x) => now - x < 10000)
    if (chatTimes.length >= 10) throw new Error('prolifica.chat: more than 10 calls in 10 seconds')
    chatTimes.push(now)
    for (const [k, v] of chatRecent) if (now - v.at > CHAT_REPEAT_MS) chatRecent.delete(k)
    const same = chatRecent.get(t)
    if (same) return same.done.then((r) => ({ ...r, duplicate: true }))
    const el = chatPiece(opts && opts.on)
    const n = ++chatN
    const done = new Promise((ok, no) => {
      // no answer: the frame is not Prolifica's app (Codinger without its own chat, say)
      const timer = setTimeout(() => { chatWait.delete(n); no(new Error('prolifica.chat: the app did not answer')) }, 20000)
      chatWait.set(n, { ok, no, timer })
      send({ t: 'chat', n, text: t, anchor: el ? anchorFor(el) : null, snippet: el ? snippetOf(el) : null })
    })
    chatRecent.set(t, { at: now, done })
    done.catch(() => chatRecent.delete(t))
    return done
  }

  function chatted(m) {
    const w = chatWait.get(m.n)
    if (!w) return
    chatWait.delete(m.n)
    clearTimeout(w.timer)
    if (m.ok && typeof m.id === 'string') w.ok({ via: 'comment', id: m.id, duplicate: !!m.duplicate })
    else w.no(new Error(`prolifica.chat: ${m.error || 'the comment was not made'}`))
  }

  const hashFocus = () => new URLSearchParams(location.hash.slice(1)).get('focus')
  if (!framed) {
    // opened on its own: #focus=<selector> still spotlights one element
    if (hashFocus()) whenReady(() => focusOn(hashFocus(), 'spot'))
    return
  }
  setInterval(placePins, 800)
  // when the page changes its own hash (it can store a view there, e.g. cohorts), send the hash to the app,
  // so that the app's URL opens the same view; leave out #focus, which the app sets
  let lastHash = location.hash
  const hashOut = () => {
    if (location.hash === lastHash) return
    lastHash = location.hash
    let h = location.hash.slice(1)
    if (/(^|&)focus=/.test(h)) { const p = new URLSearchParams(h); p.delete('focus'); h = p.toString() }
    send({ t: 'hash', hash: h ? '#' + h : '' })
  }
  for (const k of ['pushState', 'replaceState']) {
    const f = history[k]
    history[k] = function (...args) { const r = f.apply(this, args); hashOut(); return r }
  }
  addEventListener('hashchange', hashOut)
  addEventListener('click', swallow, true)
  addEventListener('click', remember, true)
  addEventListener('change', remember, true)
  addEventListener('click', (e) => { if (e.isTrusted && !picking && !isOurs(e.target) && e.target instanceof Element) lastClick = { el: e.target, at: performance.now() } }, true)
  // a ring stays until the reader clicks somewhere in the isle
  addEventListener('pointerdown', (e) => { if (focusBox && !focusBox.classList.contains('spot') && !isOurs(e.target) && (focusBox.classList.contains('ring') || focusBox.classList.contains('pf-lines'))) { clearFocus(); send({ t: 'unfocused' }) } }, true)

  addEventListener('message', (e) => {
    if (e.origin !== P.app || e.source !== window.parent) return
    const m = e.data || {}
    if (!m.prolifica) return
    if (m.t === 'pick') m.on ? startPicking() : stopPicking()
    else if (m.t === 'key' && typeof m.key === 'string') onKey({ key: m.key, preventDefault() {} })
    else if (m.t === 'pins') setPins(m.items)
    else if (m.t === 'chatted') chatted(m)
    else if (m.t === 'focus') focusOn(m.selector, m.mode || (m.dim ? 'spot' : 'flash'), m.state, m.quote).then((ok) => send({ t: 'focused', ok, selector: m.selector }))
  })

  whenReady(() => {
    send({ t: 'ready', title: document.title })
    if (hashFocus()) focusOn(hashFocus(), 'spot')
  })
})()
