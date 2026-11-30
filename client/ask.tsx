import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Anchor } from '../shared/types'
import { anchorBrief, anchorKeyOf, anchorTitle } from '../shared/anchor'
import { forAi } from '../shared/images'
import { RichInput } from './RichInput'
import { ConnectSteps } from './Settings'
import { CODINGER_URL, codingerAt, setCodingerAt, type CodingerAt } from './prefs'
import { Icon, Link, Modal, useSession } from './ui'

/**
 * Handing work to the person's own AI (the Causal Tools pattern): claude.ai and chatgpt.com can't be
 * framed (they refuse to load in an iframe), so the AI opens in a popup beside the app with the prompt
 * already typed. The MCP connector does the rest. Which AI is remembered per browser. Until the
 * person's AI has reached Prolifica once, handing off first shows how to connect it.
 */

export type AiId = 'claude' | 'chatgpt' | 'codinger'
export const AI_LABEL: Record<AiId, string> = { claude: 'Claude', chatgpt: 'ChatGPT', codinger: 'Codinger' }
const AI_IDS = Object.keys(AI_LABEL) as AiId[]
const LAST_AI_KEY = 'pf:lastAI'
// Codinger runs on the person's own machine (or through web.codinger.app; Settings, prefs.ts): its
// New session dialog opens with the prompt in it. They pick the directory and press Create; a link
// never starts a session there by itself.
const CODINGER_FIRST = `You're in Codinger, on my machine. If this is about changing an isle, work on it locally first: \
pull it down into a Codinger artifact (get_isle for its page and instructions, read_data for each bound slot) in \
~/.codinger/artifacts/<name>/, with "parent" and "isle" both set to that isle's id in artifact.json. There, "parent" \
means the isle you started from, not the parent that isle shows on Prolifica: when the publish updates that same \
isle, Codinger leaves "parent" out and the family tree stays as it is. Show it with show_artifact, and iterate there. Don't publish anything to Prolifica: I publish it from Codinger when it's ready, and \
because of "isle" that makes the isle's next version. This comes before anything below about publishing.`

export function aiUrl(ai: AiId, prompt: string) {
  const q = encodeURIComponent(prompt)
  if (ai === 'codinger') return `${CODINGER_URL[codingerAt() ?? 'web']}/?new&title=${encodeURIComponent('From Prolifica')}&prompt=${encodeURIComponent(`${CODINGER_FIRST}\n\n${prompt}`)}`
  return ai === 'claude' ? `https://claude.ai/new?q=${q}` : `https://chatgpt.com/?q=${q}`
}

export function popupAI(url: string) {
  // Codinger wants a whole window, and one tab for it is enough
  if (Object.values(CODINGER_URL).some((c) => url.startsWith(c))) return void window.open(url, 'codinger')
  const w = 520
  const h = Math.min(860, (window.screen?.availHeight ?? 900) - 80)
  const left = window.screenX + window.outerWidth - w - 24
  const top = window.screenY + 64
  const win = window.open(url, 'prolifica-ai', `width=${w},height=${h},left=${left},top=${top}`)
  if (!win) window.open(url, '_blank')
}

export function useLastAi(): [AiId, (ai: AiId) => void] {
  const [ai, setAi] = useState<AiId>(() => {
    try {
      const last = localStorage.getItem(LAST_AI_KEY) as AiId | null
      return last && AI_IDS.includes(last) ? last : 'claude'
    } catch {
      return 'claude'
    }
  })
  const choose = useCallback((next: AiId) => {
    setAi(next)
    try {
      localStorage.setItem(LAST_AI_KEY, next)
    } catch {
      /* storage unavailable */
    }
  }, [])
  // Codinger only for people who have it (their Codinger has connected)
  const { me } = useSession()
  return [ai === 'codinger' && !me?.codinger ? 'claude' : ai, choose]
}

export function AiMark({ ai, size = 13 }: { ai: AiId; size?: number }) {
  // Codinger's critter, as in its favicon
  if (ai === 'codinger')
    return (
      <svg width={size} height={size} viewBox="0 -1 16 14" shapeRendering="crispEdges" aria-hidden="true">
        <path fill="#2b98c6" d="M3 3h10v1H3zM2 4h12v5H2zM3 9h10v1H3zM0 6h2v2H0zM14 6h2v2h-2zM4 10h2v2H4zM10 10h2v2h-2z" />
        <path fill="#222" d="M5 4h1v2H5zM10 4h1v2h-1z" />
      </svg>
    )
  return ai === 'claude' ? (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="#D97757" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d="M8 2v3.2M8 10.8V14M2.8 5l2.8 1.6M10.4 9.4l2.8 1.6M2.8 11l2.8-1.6M10.4 6.6l2.8-1.6" />
    </svg>
  ) : (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="#10A37F" strokeWidth="2" aria-hidden="true">
      <circle cx="8" cy="8" r="5.2" />
      <path d="M8 4.6v6.8M4.6 8h6.8" strokeLinecap="round" />
    </svg>
  )
}

const SKIP_CONNECT_KEY = 'pf:connectedSaid'
const saidConnected = () => {
  try {
    return localStorage.getItem(SKIP_CONNECT_KEY) === '1'
  } catch {
    return false
  }
}

/** Shown instead of the hand-off while Prolifica hasn't been connected to the person's AI. */
function ConnectFirst({ ai, onGo, onClose }: { ai: AiId; onGo: () => void; onClose: () => void }) {
  const { me } = useSession()
  return (
    <Modal onClose={onClose} wide>
      <h2>Connect Prolifica to {AI_LABEL[ai]} first</h2>
      <p className="small muted" style={{ marginTop: 4 }}>
        Your AI does this through the Prolifica connector, and it doesn't look connected yet. Add it once (a minute), then come back and ask again.
        {!me && <> You'll also need an account: <Link to={`/login?next=${encodeURIComponent(location.pathname)}`}>sign in</Link>.</>}
      </p>
      <ConnectSteps />
      <div className="row" style={{ marginTop: 14 }}>
        <button
          className="btn ghost sm"
          onClick={() => {
            try {
              localStorage.setItem(SKIP_CONNECT_KEY, '1')
            } catch {
              /* storage unavailable */
            }
            onGo()
          }}
        >
          It's connected already
        </button>
        <span className="grow" />
        <button className="btn" onClick={onClose}>Not now</button>
        <button className="btn primary" onClick={onGo}>
          <span className="ask-mark"><AiMark ai={ai} /></span> Open {AI_LABEL[ai]} anyway
        </button>
      </div>
    </Modal>
  )
}

/** The first Ask in Codinger: where does it run? The answer stays in this browser (Settings changes it). */
function WhereCodinger({ onPick, onClose }: { onPick: (at: CodingerAt) => void; onClose: () => void }) {
  return (
    <Modal onClose={onClose}>
      <h2>Where does Codinger run?</h2>
      <div className="row" style={{ marginTop: 14, flexWrap: 'wrap' }}>
        <button className="btn primary" onClick={() => onPick('web')}>
          <AiMark ai="codinger" /> web.codinger.app
        </button>
        <button className="btn" onClick={() => onPick('local')}>
          <AiMark ai="codinger" /> This computer (localhost:4545)
        </button>
      </div>
    </Modal>
  )
}

/** "Ask Claude" with a caret to switch AI. */
export function AskAiButton({ prompt, disabled, onAsk, label = 'Ask' }: { prompt: string; disabled?: boolean; onAsk?: () => void; label?: string }) {
  const [ai, choose] = useLastAi()
  const { me } = useSession()
  const [gate, setGate] = useState(false)
  const [where, setWhere] = useState(false)
  const go = () => {
    if (ai === 'codinger' && !codingerAt()) return setWhere(true)
    popupAI(aiUrl(ai, prompt))
    onAsk?.()
  }
  const [menu, setMenu] = useState<{ right: number; top: number; up: boolean } | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu) return
    const close = (e: PointerEvent) => {
      const t = e.target as Node
      if (!root.current?.contains(t) && !menuRef.current?.contains(t)) setMenu(null)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [menu])
  const others = AI_IDS.filter((x) => x !== ai && (x !== 'codinger' || me?.codinger))
  return (
    <div ref={root} className="ask">
      <a
        href={aiUrl(ai, prompt)}
        className={`btn primary ask-main ${disabled ? 'disabled' : ''}`}
        aria-disabled={disabled}
        onClick={(e) => {
          e.preventDefault()
          if (disabled) return
          if (ai !== 'codinger' && !me?.connected && !saidConnected()) return setGate(true)
          go()
        }}
      >
        <span className="ask-mark"><AiMark ai={ai} /></span>
        {label} {AI_LABEL[ai]}
      </a>
      <button
        className="btn primary ask-caret"
        title="Use a different AI"
        disabled={disabled}
        onClick={() => {
          if (disabled) return
          if (menu) return setMenu(null)
          const r = root.current!.getBoundingClientRect()
          const up = window.innerHeight - r.bottom < 100
          setMenu({ right: Math.max(4, window.innerWidth - r.right), top: up ? r.top - 4 : r.bottom + 4, up })
        }}
      >
        ▾
      </button>
      {menu &&
        createPortal(
          <div ref={menuRef} className="ask-menu card" style={{ right: menu.right, top: menu.top, transform: menu.up ? 'translateY(-100%)' : undefined }}>
            {others.map((other) => (
              <button
                key={other}
                onClick={() => {
                  choose(other)
                  setMenu(null)
                }}
              >
                <AiMark ai={other} /> {label} {AI_LABEL[other]} instead
              </button>
            ))}
          </div>,
          document.body,
        )}
      {where &&
        createPortal(
          <WhereCodinger
            onClose={() => setWhere(false)}
            onPick={(at) => {
              setCodingerAt(at)
              setWhere(false)
              go()
            }}
          />,
          document.body,
        )}
      {gate &&
        createPortal(
          <ConnectFirst
            ai={ai}
            onClose={() => setGate(false)}
            onGo={() => {
              setGate(false)
              go()
            }}
          />,
          document.body,
        )}
    </div>
  )
}

// ---- asking with a description first ----

/**
 * A popover that asks what you want before handing it to your AI: the description goes into the
 * prompt. Closes on Escape or a click elsewhere (the AI switcher's menu counts as inside).
 */
export function AskPopover(props: {
  title: ReactNode
  blurb?: ReactNode
  placeholder: string
  label: string
  prompt: (want: string) => string
  onClose: () => void
  children?: ReactNode
  /** the AI can be asked without anything typed */
  optional?: boolean
  /** ready-made asks, one click to fill the box */
  suggestions?: string[]
  /** pieces of the page the ask is about (an isle's elements, or anything on an app page) */
  pieces?: AskPieces
  /** other ways in, beside the Ask button */
  actions?: ReactNode
}) {
  const { title, blurb, placeholder, label, prompt, onClose, children, optional, suggestions, pieces, actions } = props
  const picking = !!pieces?.picking
  const [want, setWant] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // while a piece is being picked the popover hides but stays, so nothing typed is lost
    if (picking) return
    const away = (e: PointerEvent) => {
      const t = e.target as Element
      if (!ref.current?.contains(t) && !t.closest?.('.ask-menu, .pop-anchor, .scrim, .lightbox')) onClose()
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', esc)
    }
  }, [onClose, picking])
  return (
    <div className="popover card" ref={ref} role="dialog" style={picking ? { display: 'none' } : undefined}>
      <b className="popover-title">{title}</b>
      {blurb && <p className="tiny muted" style={{ margin: '-4px 0 8px' }}>{blurb}</p>}
      {pieces && (
        <div className="ask-pieces">
          {pieces.list.map((a, k) => (
            <span key={anchorKeyOf(a)} className="anchor-chip ask-piece">
              <button className="link-btn ellipsis" onClick={() => pieces.focus(a)} title={a.selector}>✎ {k + 1}. {anchorTitle(a, 80)}</button>
              <button className="link-btn" onClick={() => pieces.remove(anchorKeyOf(a))} aria-label="Leave this piece out"><Icon name="close" /></button>
            </span>
          ))}
          <button className="btn sm" onClick={pieces.start} title="Point at a part of the page this is about">
            <Icon name="pick" /> {pieces.list.length ? 'Pick another' : (pieces.label ?? 'Pick a piece')}
          </button>
        </div>
      )}
      {suggestions && suggestions.length > 0 && (
        <div className="ask-suggest">
          {suggestions.map((x) => (
            <button key={x} className={want === x ? 'on' : ''} onClick={() => setWant(x)}>{x}</button>
          ))}
        </div>
      )}
      <RichInput autoFocus minRows={3} placeholder={placeholder} value={want} onChange={setWant} />
      <div className="row" style={{ marginTop: 8 }}>
        <AskAiButton
          label={label}
          prompt={prompt(forAi(want.trim()))}
          disabled={!optional && !want.trim()}
          onAsk={() => {
            pieces?.clear()
            onClose()
          }}
        />
        {actions}
      </div>
      {children}
    </div>
  )
}

/** A button that opens an AskPopover under it. */
export function AskPopoverButton(props: Omit<Parameters<typeof AskPopover>[0], 'onClose'> & { button: ReactNode; align?: 'left' | 'right'; className?: string }) {
  const { button, align = 'right', className = 'btn primary', ...rest } = props
  const [open, setOpen] = useState(false)
  const [ai] = useLastAi()
  const picking = !!rest.pieces?.picking
  return (
    <span className="pop-anchor">
      <button
        className={`${className} ${open ? 'on' : ''}`}
        onClick={() => (picking ? rest.pieces!.cancel() : setOpen((o) => !o))}
        aria-expanded={open}
        title={picking ? 'Stop picking' : undefined}
      >
        <span className="ask-mark"><AiMark ai={ai} /></span>
        {picking ? 'Picking… (Esc)' : button}
      </button>
      {open && (
        <div className={`pop-${align}`}>
          <AskPopover {...rest} onClose={() => setOpen(false)} />
        </div>
      )}
    </span>
  )
}

// ---- asking about whatever page you're on ----

/** Pieces of an isle picked for an ask: the isle page owns them, the header's Ask shows them. */
export interface AskPieces {
  list: Anchor[]
  picking: boolean
  start: () => void
  cancel: () => void
  remove: (key: string) => void
  clear: () => void
  /** ring it in the isle */
  focus: (a: Anchor) => void
  /** what the pick button says before anything's picked */
  label?: string
}

/** What the header's Ask button knows about the page you're on. */
export interface AskTopic {
  /** "this isle", "your data" */
  about: string
  /** what the AI should read first, as the prompt's opening */
  context: string
  suggestions?: string[]
  pieces?: AskPieces
  /** an isle: open "same look, my data" */
  useData?: () => void
}

type TopicSlot = { topic: AskTopic | null; set: (t: AskTopic | null) => void }
export const AskTopicContext = createContext<TopicSlot>({ topic: null, set: () => {} })

/**
 * A page says what it's about while it's shown; the header's Ask button builds on it. It's re-sent when
 * its data changes (functions don't count, so pass stable ones).
 */
export function useAskTopic(topic: AskTopic | null) {
  const { set } = useContext(AskTopicContext)
  const key = topic ? JSON.stringify(topic) : ''
  useEffect(() => {
    set(topic)
    return () => set(null)
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** The header's Ask: one steady way to hand anything on the site to your AI. */
export function HeaderAsk() {
  const { topic } = useContext(AskTopicContext)
  const page = usePagePieces()
  const pieces = topic?.pieces ?? page
  const general = `Using the Prolifica connector (${location.origin}/mcp), act for me on Prolifica: my data, my isles and the public archipelago. Read the guide tool first if you haven't.`
  return (
    <AskPopoverButton
      className="btn sm header-ask"
      align="right"
      button={<span className="hide-sm">Ask</span>}
      title={topic ? `Ask your AI about ${topic.about}` : 'Ask your AI'}
      placeholder={topic ? `What do you want to know or change about ${topic.about}?` : 'e.g. make an isle from my running log, or find isles about city budgets'}
      label="Ask"
      suggestions={topic?.suggestions}
      pieces={pieces}
      actions={
        topic?.useData && (
          <button className="btn" onClick={topic.useData}>
            <Icon name="data" /> Use your own data
          </button>
        )
      }
      prompt={(want) =>
        `${topic?.context ?? general}${topic?.pieces ? piecesText(pieces.list) : pageText(pieces.list)}\n\n${want}`
      }
    />
  )
}

/**
 * Picking things on an app page (not an isle) for the header's Ask: hover rings the nearest sensible
 * thing (a card, a link, a row, a heading), a click takes it, Esc stops. Forgotten when you change page.
 */
function usePagePieces(): AskPieces {
  const [held, setHeld] = useState<{ path: string; list: Anchor[] }>({ path: '', list: [] })
  const [picking, setPicking] = useState(false)
  const list = held.path === location.pathname ? held.list : []
  useEffect(() => {
    if (!picking) return
    const ring = document.createElement('div')
    ring.className = 'page-pick-ring'
    document.body.appendChild(ring)
    document.body.classList.add('page-picking')
    const at = (e: Event) => {
      const el = e.target as Element
      if (!(el instanceof Element) || el.closest('header.nav, .popover, .page-pick-ring, .scrim')) return null
      return el.closest(PICKABLE) ?? el
    }
    const move = (e: PointerEvent) => {
      const el = at(e)
      if (!el) return void (ring.style.display = 'none')
      const r = el.getBoundingClientRect()
      Object.assign(ring.style, { display: 'block', left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px` })
    }
    const swallow = (e: Event) => {
      if (!at(e)) return
      e.preventDefault()
      e.stopPropagation()
    }
    const click = (e: MouseEvent) => {
      const el = at(e)
      if (!el) return
      e.preventDefault()
      e.stopPropagation()
      const a = describe(el)
      setHeld((h) => ({ path: location.pathname, list: [...(h.path === location.pathname ? h.list : []).filter((x) => x.selector !== a.selector), a] }))
      setPicking(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setPicking(false)
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerdown', swallow, true)
    window.addEventListener('mousedown', swallow, true)
    window.addEventListener('click', click, true)
    window.addEventListener('keydown', esc)
    return () => {
      ring.remove()
      document.body.classList.remove('page-picking')
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerdown', swallow, true)
      window.removeEventListener('mousedown', swallow, true)
      window.removeEventListener('click', click, true)
      window.removeEventListener('keydown', esc)
    }
  }, [picking])
  const start = useCallback(() => setPicking(true), [])
  const cancel = useCallback(() => setPicking(false), [])
  const remove = useCallback((key: string) => setHeld((h) => ({ ...h, list: h.list.filter((a) => anchorKeyOf(a) !== key) })), [])
  const clear = useCallback(() => setHeld({ path: '', list: [] }), [])
  const focus = useCallback((a: Anchor) => {
    const el = document.querySelector(a.selector)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.classList.remove('page-pick-flash')
    void (el as HTMLElement).offsetWidth
    el.classList.add('page-pick-flash')
  }, [])
  return { list, picking, start, cancel, remove, clear, focus, label: 'Select on page' }
}

const PICKABLE = 'a, button, li, tr, article, figure, img, h1, h2, h3, h4, p, pre, .card, [data-id]'

/** A picked thing as the AI will read it: what it says, and a selector that finds it again. */
function describe(el: Element): Anchor {
  const text = (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('alt') || '').replace(/\s+/g, ' ').trim()
  const href = el.closest('a')?.getAttribute('href') ?? undefined
  return { selector: cssPath(el), label: text.length > 80 ? text.slice(0, 79) + '…' : text || el.tagName.toLowerCase(), tag: el.tagName.toLowerCase(), text: href }
}

function cssPath(el: Element): string {
  const parts: string[] = []
  for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
    if (n.id) { parts.unshift(`#${CSS.escape(n.id)}`); break }
    const p: Element | null = n.parentElement
    const same = p ? [...p.children].filter((c) => c.tagName === n!.tagName) : []
    parts.unshift(same.length > 1 ? `${n.tagName.toLowerCase()}:nth-of-type(${same.indexOf(n) + 1})` : n.tagName.toLowerCase())
  }
  return parts.join(' > ')
}

const pageText = (list: Anchor[]) =>
  list.length
    ? `\n\nI'm looking at ${location.href}. This is about ${list.length === 1 ? 'this' : 'these'} on it:\n${list.map((a, k) => `${k + 1}. "${a.label}"${a.text ? ` (links to ${new URL(a.text, location.href).href})` : ''}`).join('\n')}`
    : ''

const piecesText = (list: Anchor[]) =>
  list.length
    ? `\n\nThis is about ${list.length === 1 ? 'one piece' : 'these pieces'} of the page:\n${list.map((a, k) => `${k + 1}. ${anchorBrief(a)}`).join('\n')}`
    : ''

export function AskTopicProvider({ children }: { children: ReactNode }) {
  const [topic, set] = useState<AskTopic | null>(null)
  return <AskTopicContext.Provider value={{ topic, set }}>{children}</AskTopicContext.Provider>
}

