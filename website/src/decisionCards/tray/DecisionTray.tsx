/**
 * The decision tray: one flat tray at the bottom of the dashboard's main area that holds
 * the owner's waiting decision cards from every Bot and chat, in the gateway's order.
 *
 * Shown only while the `decision_cards` Feature Preview is on and something waits (a
 * card, an answer still leaving, a list that could not be read). The count on the left
 * says how many wait; the row beside it scrolls sideways when the cards do not fit, its
 * cut ends fading over `EDGE_FADE_PX`. A card opens in place: its slot grows to the open
 * width and pushes the cards beside it aside, on one clock (`trayMotion`). An answer goes
 * to the card's own chat and Bot (`useDecisionCards`); the card shows its done face for
 * the hold, flies back to the count and the count drops when it lands (`useLeaving`,
 * `flightLayer`). The layout and motion follow a mock the maintainer approved; its
 * numbers live in `constants.ts`. The tray minimizes in place to a pill with the count.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { Minus } from 'lucide-react'
import { Btn } from '../../components/ui'
import Clickable from '../../components/Clickable'
import ErrorNotice from '../../components/ErrorNotice'
import { useAppSelector } from '../../store'
import { selectComposerBusy } from '../../store/chat/selectors'
import { slotRowByKey } from '../../store/slotIndex'
import { useReducedMotion } from '../../hooks/useReducedMotion'
import { useMemberRosterViews } from '../../state/useMemberProjection'
import type { DecisionCard } from '../../api/decisionCards'
import { memberSlugOf, useDecisionCards, type AnswerRefusal } from '../useDecisionCards'
import {
  EDGE_FADE_PX, FRONT_W, FRONT_W_NARROW, GAP, LEAVE_MS, MIN_MS, NARROW_MAX, OPEN_MAX_H, OPEN_MAX_VH, OPEN_TOP_ROOM, OPEN_W,
  PILL_H, RIDER, ROW_BLEED_PX, SMALL_W, SMALL_W_NARROW, TRAY_BOTTOM, TRAY_CAP, TRAY_PAD, TRAY_SIDE,
} from './constants'
import { launchFlight, type FlightHandle } from './flightLayer'
import { themePalette, rgbCss, type FlightPalette } from './palette'
import { closeCard, openCard, placeOnSlot, rest, slideOut, type CardParts, type Motion } from './trayMotion'
import { TrayCard, type TrayCardParts } from './TrayCard'
import { FaceStack, TrayCount, type Face } from './TrayCount'
import { useLeaving, type Leaving } from './useLeaving'

const MIN_KEY = 'kirocrew.decisionTray.minimized'
/**
 * How the tray goes once its last card has landed and the count is 0: the one place that
 * close lives (with the last card keeping its slot until it lands, in `onFly`).
 * shortcut: a fade and a 10 px drop; the redesigned empty-tray close replaces it here.
 */
const EMPTY_TRAY_EXIT = { opacity: 0, y: 10, transition: { duration: LEAVE_MS / 1000 } }
const NOTICE_BOX = 'rounded-lg border border-border bg-bg-elevated px-3 py-2'

function refusalText(refusal: AnswerRefusal, t: (key: string) => string): string {
  if (refusal.kind === 'gone') return t('decisionCards.gone')
  if (refusal.kind === 'answered') return t('decisionCards.answered_elsewhere')
  if (refusal.kind === 'busy') return t('decisionCards.thread_busy')
  if (refusal.kind === 'waiting') return t('decisionCards.thread_waiting')
  if (refusal.kind === 'rate_limited') return t('decisionCards.rate_limited')
  return t('decisionCards.not_sent')
}

function useNarrow(): boolean {
  const query = `(max-width: ${NARROW_MAX}px)`
  const mq = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query) : null)
  const [narrow, setNarrow] = useState(() => mq()?.matches ?? false)
  useEffect(() => {
    const m = mq()
    if (!m) return
    const on = () => setNarrow(m.matches)
    m.addEventListener?.('change', on)
    return () => m.removeEventListener?.('change', on)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query])
  return narrow
}

/** The flight's colours, recomputed when the theme, its mode or the OS scheme changes. */
function useThemePalette(): FlightPalette {
  const [p, setP] = useState(() => themePalette(document.documentElement))
  useEffect(() => {
    const again = () => setP(themePalette(document.documentElement))
    const mo = new MutationObserver(again)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-mode', 'style', 'class'] })
    const dark = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null
    dark?.addEventListener?.('change', again)
    return () => {
      mo.disconnect()
      dark?.removeEventListener?.('change', again)
    }
  }, [])
  return p
}

function readMinimized(): boolean {
  try { return localStorage.getItem(MIN_KEY) === '1' } catch { return false }
}

/** The row: the gateway's cards, with each answered card still where it sat. */
function rowOf(cards: readonly DecisionCard[], leaving: readonly Leaving[]): DecisionCard[] {
  const ids = new Set(cards.map(c => c.card_id))
  const out = [...cards]
  for (const l of [...leaving].sort((a, b) => a.at - b.at)) {
    if (!ids.has(l.card.card_id)) out.splice(Math.min(l.at, out.length), 0, l.card)
  }
  return out
}

/** How tall an open card may grow above the row. */
function roomAbove(tray: HTMLElement): number {
  const main = document.getElementById('main-content')
  const top = (main?.getBoundingClientRect().top ?? 0) + OPEN_TOP_ROOM + RIDER.openSize
  const bottom = tray.getBoundingClientRect().bottom - TRAY_PAD.bottom
  return Math.max(160, Math.min(OPEN_MAX_H, window.innerHeight * OPEN_MAX_VH, bottom - top))
}

export default function DecisionTray() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { on, cards, listFailed, listStale, sending, refusal, answer, dismissRefusal } = useDecisionCards()
  const reduced = useReducedMotion()
  const narrow = useNarrow()
  const palette = useThemePalette()
  const baseId = useId()
  const [openId, setOpenId] = useState<string | null>(null)
  const [closing, setClosing] = useState<string | null>(null)
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const [size, setSize] = useState({ W: OPEN_W, room: OPEN_MAX_H })
  const [minimized, setMinimized] = useState(readMinimized)
  const [said, setSaid] = useState('')
  const [fade, setFade] = useState({ l: false, r: false })
  // The tray animates its own box only while it folds to the pill or back: every other
  // change of its size is the row's motion, which moves its parts itself.
  const [folding, setFolding] = useState(false)
  const tray = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const countN = useRef<HTMLSpanElement>(null)
  const parts = useRef(new Map<string, TrayCardParts>())
  const lifted = useRef<{ id: string; W: number; H: number } | null>(null)
  const motions = useRef(new Set<Motion>())
  const flights = useRef(new Set<FlightHandle>())
  const smallW = narrow ? SMALL_W_NARROW : SMALL_W
  const rowsRef = useRef<DecisionCard[]>([])

  const partsOf = useCallback((id: string): CardParts | null => {
    const p = parts.current.get(id)
    if (!p?.slot || !p.card || !tray.current || !strip.current) return null
    return { tray: tray.current, strip: strip.current, slot: p.slot, card: p.card, small: p.small, large: p.large, rider: p.rider, title: p.title }
  }, [])

  const track = (m: Motion) => {
    motions.current.add(m)
    void m.finished.then(() => motions.current.delete(m))
    return m
  }

  // After a card has left: the card now in its place, else the one before it, else the tray's count.
  const focusAt = useCallback((at: number, gone: string) => {
    const rest = rowsRef.current.filter(c => c.card_id !== gone)
    const next = rest[Math.min(at, rest.length - 1)]
    const el = next ? parts.current.get(next.card_id)?.small : null
    if (el) el.focus({ preventScroll: true })
    else document.getElementById('main-content')?.focus({ preventScroll: true })
  }, [])

  const onFly = useCallback((l: Leaving) => {
    const id = l.card.card_id
    const p = partsOf(id)
    if (lifted.current?.id === id) lifted.current = null
    const others = rowsRef.current.some(c => c.card_id !== id)
    if (p && !reduced) {
      const f = launchFlight({ card: p.card, target: () => countN.current, palette, late: !narrow })
      flights.current.add(f)
      // The last card keeps its place until it lands: the count it lands on stays.
      if (others) track(slideOut(p.tray, p.slot, false, () => {}))
    }
    focusAt(l.at, id)
  }, [focusAt, narrow, palette, partsOf, reduced])

  const leave = useLeaving({ reduced, onFly })
  const rows = useMemo(() => rowOf(cards, leave.leaving), [cards, leave.leaving])
  rowsRef.current = rows
  const leavingOf = useMemo(() => new Map(leave.leaving.map(l => [l.card.card_id, l])), [leave.leaving])

  const slugs = useMemo(() => [...new Set(rows.map(c => memberSlugOf(c.slot) ?? c.owner_name))], [rows])
  const roster = useMemberRosterViews(slugs)
  const faceOf = useCallback((c: DecisionCard): Face => {
    const v = roster.get(memberSlugOf(c.slot) ?? c.owner_name)
    return { name: v?.display_name || c.owner_name, avatar: v?.avatar }
  }, [roster])
  const faces = useMemo(() => {
    const seen = new Map<string, Face>()
    for (const c of rows) if (!seen.has(c.owner_name)) seen.set(c.owner_name, faceOf(c))
    return [...seen.values()].slice(0, 3)
  }, [faceOf, rows])

  const openCardData = rows.find(c => c.card_id === openId) ?? null
  // The card's own thread, open on screen or not: its composer-busy signal, or the slot
  // list saying its turn runs (the only signal a chat nobody has open gets).
  const busy = useAppSelector(s => (openCardData
    ? selectComposerBusy(s, openCardData.slot) || !!slotRowByKey(s.dashboard.slots, openCardData.slot)?.running
    : false))
  const wait = sending ? t('decisionCards.sending_answer') : busy ? t('decisionCards.wait_for_bot') : null

  // An answer the gateway refused: the card is back in the list (`useDecisionCards`), so
  // it stops leaving and comes back to rest in the row, the refusal line saying why.
  useEffect(() => {
    if (!refusal) return
    const l = leavingOf.get(refusal.cardId)
    if (!l) return
    leave.cancel(refusal.cardId)
    const p = partsOf(refusal.cardId)
    if (lifted.current?.id === refusal.cardId) lifted.current = null
    if (p) {
      rest(p)
      p.tray.style.transform = ''
      p.tray.dataset.pin = '0'
    }
  }, [refusal, leavingOf, leave, partsOf])

  // Open and close, by what `openId` says now.
  useLayoutEffect(() => {
    const prev = lifted.current
    if ((prev?.id ?? null) === openId) return
    const switching = openId !== null
    if (prev && !leavingOf.has(prev.id)) {
      const p = partsOf(prev.id)
      setClosing(prev.id)
      if (p) {
        track(closeCard(p, { w0: smallW, W: prev.W, H: prev.H }, reduced, () => {
          setClosing(c => (c === prev.id ? null : c))
          // The open face goes with the close's last frame, also when it ran in one step.
          redraw()
          if (!switching && lifted.current === null) parts.current.get(prev.id)?.small?.focus({ preventScroll: true })
        }, switching))
      }
    }
    lifted.current = null
    if (!openId) return
    const p = partsOf(openId)
    if (!p?.large) return
    const H = Math.min(p.large.offsetHeight, size.room)
    lifted.current = { id: openId, W: size.W, H }
    track(openCard(p, { w0: smallW, W: size.W, H }, reduced, () => {
      p.large?.querySelector<HTMLElement>('[data-decision-send]:not(:disabled)')?.focus({ preventScroll: true })
    }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId])

  // The row's cut ends fade; a vertical wheel scrolls it sideways; an open card follows its slot.
  const measure = useCallback(() => {
    const s = strip.current
    if (!s) return
    const scrolls = s.scrollWidth > s.clientWidth + 0.5
    setFade(f => {
      const l = scrolls && s.scrollLeft > 1, r = scrolls && s.scrollLeft < s.scrollWidth - s.clientWidth - 1
      return f.l === l && f.r === r ? f : { l, r }
    })
    const lf = lifted.current
    if (lf && motions.current.size === 0) {
      const p = partsOf(lf.id)
      if (p) placeOnSlot(p, lf.W, lf.H)
    }
  }, [partsOf])
  useLayoutEffect(measure, [measure, rows, minimized, narrow])
  useEffect(() => {
    const s = strip.current
    if (!s) return
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || s.scrollWidth <= s.clientWidth) return
      e.preventDefault()
      s.scrollBy({ left: e.deltaY })
    }
    s.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('resize', measure)
    return () => {
      s.removeEventListener('wheel', wheel)
      window.removeEventListener('resize', measure)
    }
  })

  useEffect(() => {
    if (!openId) return
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpenId(null) }
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [openId])

  useEffect(() => () => {
    for (const m of motions.current) m.stop()
    for (const f of flights.current) f.cancel()
  }, [])

  // A card that left the list without an answer from here (answered elsewhere, withdrawn) closes.
  useEffect(() => {
    if (openId && !rows.some(c => c.card_id === openId)) setOpenId(null)
  }, [openId, rows])

  const open = (c: DecisionCard) => {
    const tr = tray.current
    if (!tr || openId === c.card_id) return
    // Known and accepted: an answered card still holding its done face flies at once.
    for (const l of leave.leaving) if (l.stage === 'done') leave.fly(l.card.card_id)
    const inner = tr.getBoundingClientRect().width - TRAY_PAD.left - TRAY_PAD.right
    setSize({ W: narrow ? inner : Math.min(OPEN_W, inner), room: roomAbove(tr) })
    setOpenId(c.card_id)
  }

  const onAnswer = (c: DecisionCard, answerId: string, label: string) => {
    if (!answer(c, answerId)) return
    const at = rows.findIndex(x => x.card_id === c.card_id)
    const bot = faceOf(c).name
    leave.start({ card: c, at: Math.max(0, at), label, bot })
    setOpenId(null)
    parts.current.get(c.card_id)?.card?.focus({ preventScroll: true })
    const left = rows.length - 1
    setSaid(left > 0 ? t('decisionCards.said_left', { name: bot, n: left }) : t('decisionCards.said_all', { name: bot }))
  }

  const ask = (c: DecisionCard) => {
    setOpenId(null)
    navigate(`/members?member=${encodeURIComponent(c.owner_name)}`)
  }

  const minimize = (v: boolean) => {
    setOpenId(null)
    setFolding(!reduced)
    setMinimized(v)
    try { localStorage.setItem(MIN_KEY, v ? '1' : '0') } catch { /* private mode: the choice lasts this page */ }
  }

  if (!on) return null
  const shown = rows.length > 0 || listFailed
  const anyLifted = openId !== null || closing !== null || leave.leaving.some(l => l.stage === 'done')
  // The answered card holding its done face is still the card in front: the label and
  // the dimmed page stay until it takes off.
  const holding = leave.leaving.find(l => l.stage === 'done')?.card ?? null
  const frontCard = openCardData ?? holding
  const frontFace = frontCard ? faceOf(frontCard) : null
  const fx = {
    '--count-fg': rgbCss(palette.countFg),
    '--fx-main': rgbCss(palette.main),
    '--fx-neighbour': rgbCss(palette.neighbour),
    '--fx-contrast': rgbCss(palette.contrast),
    '--fx-highlight': rgbCss(palette.highlight),
  } as React.CSSProperties

  return (
    <section
      aria-label={t('decisionCards.region_label')}
      data-testid="decision-tray-area"
      className="relative z-[41] flex-none flex flex-col items-center gap-2 pointer-events-none"
      style={{ ...fx, paddingLeft: TRAY_SIDE, paddingRight: TRAY_SIDE, paddingBottom: shown ? TRAY_BOTTOM : 0 }}
    >
      <p className="sr-only" role="status" aria-live="polite" data-testid="decision-tray-said">{said}</p>
      {/* The page dims under an open card; a press on it closes the card. */}
      {frontCard !== null && (
        <div role="presentation" aria-hidden data-testid="decision-tray-scrim" className="fixed inset-0 z-[-1] pointer-events-auto bg-[color-mix(in_srgb,var(--bg)_62%,rgba(0,0,0,.10))] [[data-mode=dark]_&]:bg-black/50" onClick={() => setOpenId(null)} />
      )}
      {(listFailed || (listStale && !refusal) || refusal) && (
        <div className="flex flex-col gap-2 w-full pointer-events-auto" style={{ maxWidth: TRAY_CAP }}>
          {/* No hand-off: the composer draft above the tray is unsaved local state. */}
          {listFailed && <div className={NOTICE_BOX}><ErrorNotice message={t('decisionCards.list_unavailable')} variant="inline" /></div>}
          {/* No hand-off: the same composer draft. A refused answer already says what
              happened, so the stale line stays out of its way. */}
          {listStale && !refusal && <div className={NOTICE_BOX}><ErrorNotice message={t('decisionCards.list_stale')} variant="inline" impact="partial" /></div>}
          {/* No hand-off: the same composer draft. */}
          {refusal && <div className={NOTICE_BOX}><ErrorNotice message={refusalText(refusal.refusal, t)} variant="inline" onDismiss={dismissRefusal} /></div>}
        </div>
      )}
      <AnimatePresence>
        {rows.length > 0 && (
          <motion.div
            key="tray"
            layout={folding}
            onLayoutAnimationComplete={() => setFolding(false)}
            data-testid="decision-tray"
            data-minimized={minimized || undefined}
            exit={reduced ? undefined : EMPTY_TRAY_EXIT}
            transition={{ layout: { duration: MIN_MS / 1000, ease: [0.32, 0, 0.24, 1] } }}
            className="relative pointer-events-auto"
            style={{ maxWidth: `min(${TRAY_CAP}px, 100%)`, borderRadius: minimized ? 16 : 18 }}
          >
            <div ref={tray} className="relative" style={{ width: 'max-content', maxWidth: '100%', borderRadius: 'inherit' }}>
            <div aria-hidden className="absolute inset-0 rounded-[inherit] bg-[color-mix(in_srgb,var(--bg-elevated)_94%,transparent)] shadow-[0_0_0_1px_var(--border),0_8px_24px_rgba(0,0,0,.12)]" />
            {minimized
              ? (
                <Clickable
                  data-testid="decision-tray-pill"
                  aria-label={t('decisionCards.expand', { n: rows.length })}
                  onClick={() => minimize(false)}
                  className="relative flex items-center gap-2 px-2 whitespace-nowrap rounded-[16px] focus-visible:outline-2 focus-visible:outline-accent"
                  style={{ height: PILL_H }}
                >
                  <FaceStack faces={faces} size={20} ring={1.5} />
                  <span className="inline-grid place-items-center min-w-[22px] h-[22px] rounded-[11px] px-[7px] bg-accent-subtle text-[12px] font-bold tabular-nums" style={{ color: 'var(--count-fg)' }}>
                    {rows.length}
                  </span>
                </Clickable>
              )
              : (
                <div
                  className="relative flex items-end"
                  style={{ gap: GAP, padding: `${TRAY_PAD.top}px ${TRAY_PAD.right}px ${TRAY_PAD.bottom}px ${TRAY_PAD.left}px` }}
                >
                  <TrayCount ref={countN} count={rows.length} faces={faces} front={frontFace} width={narrow ? FRONT_W_NARROW : FRONT_W} reduced={reduced} />
                  {/* The row's cut ends fade into the tray. Drawn over the row rather than as a
                      mask on it: a mask would also hide the open card, which stands above the row. */}
                  <div className="relative min-w-0 flex" style={{ marginLeft: -ROW_BLEED_PX, marginRight: -ROW_BLEED_PX }}>
                  <div
                    ref={strip}
                    data-testid="decision-tray-row"
                    onScroll={measure}
                    className="min-w-0 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                    style={{
                      paddingTop: 14, marginTop: -14, paddingBottom: TRAY_PAD.bottom, marginBottom: -TRAY_PAD.bottom,
                      scrollSnapType: anyLifted ? 'none' : narrow ? 'x mandatory' : 'x proximity',
                      scrollPaddingInline: EDGE_FADE_PX, overscrollBehaviorX: 'contain',
                    }}
                  >
                    <div className="flex items-end w-max" style={{ gap: GAP, paddingLeft: ROW_BLEED_PX, paddingRight: ROW_BLEED_PX }}>
                      {rows.map((c, i) => {
                        const l = leavingOf.get(c.card_id)
                        const stage = l ? 'done' : c.card_id === openId ? 'open' : 'rest'
                        const face = faceOf(c)
                        return (
                          <TrayCard
                            key={c.card_id}
                            card={c}
                            botName={face.name}
                            avatar={face.avatar}
                            smallW={smallW}
                            stage={stage}
                            // The card still lifted (its close starts in this commit) keeps its open face.
                            showLarge={c.card_id === openId || c.card_id === closing || c.card_id === lifted.current?.id || !!l}
                            openW={size.W}
                            room={size.room}
                            titleId={`${baseId}-t${i}`}
                            wait={c.card_id === openId ? wait : null}
                            done={l ? { label: l.label } : null}
                            reduced={reduced}
                            parts={p => { parts.current.set(c.card_id, p) }}
                            onOpen={() => open(c)}
                            onAnswer={onAnswer}
                            onAsk={() => ask(c)}
                          />
                        )
                      })}
                    </div>
                  </div>
                  {(['l', 'r'] as const).map(side => (
                    <div
                      key={side}
                      aria-hidden
                      data-testid={`decision-tray-fade-${side}`}
                      data-on={fade[side] || undefined}
                      // From the row's top padding, so a cut card's Bot fades with it.
                      className="absolute -top-[14px] bottom-0 z-[1] pointer-events-none transition-opacity duration-150"
                      style={{
                        [side === 'l' ? 'left' : 'right']: 0, width: EDGE_FADE_PX, opacity: fade[side] ? 1 : 0,
                        background: `linear-gradient(to ${side === 'l' ? 'right' : 'left'}, var(--bg-elevated), transparent)`,
                      }}
                    />
                  ))}
                  </div>
                  <div className="flex-none self-stretch flex flex-col" style={{ marginTop: -12 }}>
                    <Btn
                      aria-label={t('decisionCards.minimize')}
                      data-testid="decision-tray-minimize"
                      onClick={() => minimize(true)}
                      className="w-[26px] h-[26px] p-0 justify-center border-0 bg-transparent text-muted-strong hover:bg-bg-hover"
                    >
                      <Minus size={14} aria-hidden />
                    </Btn>
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  )
}
