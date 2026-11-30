import type { Anchor } from './types'

/**
 * The key that groups the marks on one piece: the selector, and for a run of text also the quote and
 * its occurrence, so each quote in an element is a piece of its own. A piece with no quote keeps the
 * plain selector as its key, as before quotes existed.
 */
export function anchorKeyOf(anchor: Anchor | null | undefined): string {
  const sel = anchor?.selector?.trim() ?? ''
  if (!sel || !anchor?.quote?.text) return sel
  return `${sel} >> "${anchor.quote.text}"#${anchor.quote.nth || 1}`
}

const clip = (s: string, n: number) => ((s = s.replace(/\s+/g, ' ').trim()).length > n ? s.slice(0, n - 1) + '…' : s)

/** A short name for a piece, for a chip: the quote, else the kind and the label. */
export function anchorTitle(a: Anchor, max = 120): string {
  if (a.quote?.text) return `“${clip(a.quote.text, max)}”`
  const kind = a.kind ? a.kind.charAt(0).toUpperCase() + a.kind.slice(1) : ''
  return kind && a.label ? `${kind} · ${clip(a.label, max)}` : a.label ? clip(a.label, max) : a.selector
}

/** One line on a piece for an agent: what it is, what it says, what is in it, and how to find it. */
export function anchorBrief(a: Anchor): string {
  const bits: string[] = []
  if (a.quote?.text) bits.push(`the words “${clip(a.quote.text, 400)}”${a.quote.nth > 1 ? ` (occurrence ${a.quote.nth})` : ''}${a.text ? ` in the ${a.tag === 'blockquote' ? 'quote' : 'text'} “${clip(a.text, 240)}”` : ''}${a.label ? `, in “${clip(a.label, 100)}”` : ''}`)
  else bits.push(`${a.kind ?? a.tag ?? 'element'}${a.label ? ` “${clip(a.label, 160)}”` : ''}${a.contains ? ` (contains ${a.contains})` : ''}`)
  bits.push(`selector ${a.selector}`)
  return bits.join(', ')
}
