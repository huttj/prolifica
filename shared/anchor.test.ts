import { describe, expect, it } from 'vitest'
import { anchorBrief, anchorKeyOf, anchorTitle } from './anchor'

describe('anchorKeyOf', () => {
  it('keeps the plain selector for an element, as before quotes', () => {
    expect(anchorKeyOf({ selector: ' [data-pid="chart"] ' })).toBe('[data-pid="chart"]')
    expect(anchorKeyOf(null)).toBe('')
  })
  it('makes each quote in an element a piece of its own', () => {
    const a = anchorKeyOf({ selector: '[data-pid="card"]', quote: { text: 'the network', nth: 1 } })
    const b = anchorKeyOf({ selector: '[data-pid="card"]', quote: { text: 'the network', nth: 2 } })
    const c = anchorKeyOf({ selector: '[data-pid="card"]', quote: { text: 'seeded the desire', nth: 1 } })
    expect(new Set([a, b, c, '[data-pid="card"]']).size).toBe(4)
  })
})

describe('anchorTitle', () => {
  it('says the quote for a run of text', () => {
    expect(anchorTitle({ selector: 'body', label: 'Card', quote: { text: 'you  pile\non', nth: 1 } })).toBe('“you pile on”')
  })
  it('says the kind and the label for an element', () => {
    expect(anchorTitle({ selector: 'p', kind: 'paragraph', label: 'Maybe the urge' })).toBe('Paragraph · Maybe the urge')
    expect(anchorTitle({ selector: 'p', label: 'Mood chart' })).toBe('Mood chart')
    expect(anchorTitle({ selector: 'div > p' })).toBe('div > p')
  })
})

describe('anchorBrief', () => {
  it('tells an agent what is in a section', () => {
    expect(anchorBrief({ selector: '[data-pid="c"]', kind: 'card', label: 'Connectivity', contains: '2 quotes, 1 paragraph' }))
      .toBe('card “Connectivity” (contains 2 quotes, 1 paragraph), selector [data-pid="c"]')
  })
  it('tells an agent the words and the text around them', () => {
    expect(anchorBrief({ selector: '[data-pid="c"]', kind: 'text', tag: 'p', label: 'Connectivity', text: 'The network seeded the desire.', quote: { text: 'seeded the desire', nth: 1 } }))
      .toBe('the words “seeded the desire” in the text “The network seeded the desire.”, in “Connectivity”, selector [data-pid="c"]')
  })
})
