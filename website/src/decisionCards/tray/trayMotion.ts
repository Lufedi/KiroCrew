/**
 * The tray's three motions, each on one clock: a card opening in the row, closing back
 * to its place, and the row closing the place an answered card left.
 *
 * Imperative and geometric, as the approved mock's are: every frame sets the slot's
 * width first (so the cards beside it move in that same frame) and then puts the card on
 * its slot. An open card stands on its slot, as wide as the slot has become, grown upward
 * from the row's bottom edge, and wholly inside the tray; a card the row's end would cut
 * scrolls the row so it shows in full, which pushes the cards on its left to the left, and
 * the row stops where it can rest (`revealTarget`).
 * Its open face is laid out at the open width from the first frame and only scales, so
 * nothing reflows at the end of a motion. One `animate()` drives each motion: the slot,
 * the card, its two faces, its rider and the tray's own place.
 */
import { animate } from 'framer-motion'
import {
  CLOSE_FACE_OUT, CLOSE_MS, EASE_GROW, EDGE_FADE_PX, GAP, ROW_BLEED_PX, OPEN_FACE_IN, OPEN_MS, RIDER, SLIDE_MS, SMALL_H, TRAY_PAD, TRAY_SIDE,
} from './constants'
import { win } from './flightPath'

export interface CardParts {
  tray: HTMLElement
  strip: HTMLElement
  slot: HTMLElement
  card: HTMLElement
  small: HTMLElement | null
  large: HTMLElement | null
  rider: HTMLElement | null
  /** The one title a person sees in every state (`TrayCard`'s shared title). */
  title: HTMLElement | null
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
const lerp = (a: number, b: number, p: number) => a + (b - a) * p

export interface Motion { stop: () => void; finished: Promise<void> }

const DONE: Motion = { stop: () => {}, finished: Promise.resolve() }

function run(ms: number, reduced: boolean, draw: (p: number) => void, end: () => void): Motion {
  if (reduced) {
    draw(1)
    end()
    return DONE
  }
  draw(0)
  let stopped = false
  const a = animate(0, 1, { duration: ms / 1000, ease: [...EASE_GROW], onUpdate: draw })
  const finished = a.then(() => { if (!stopped) end() })
  return { stop: () => { stopped = true; a.stop() }, finished: Promise.resolve(finished) }
}

/** The tray's offset from its centred place, so its left edge stays at *left* (clamped to the area). */
export function pinTray(tray: HTMLElement, left: number | null): void {
  const area = tray.parentElement?.getBoundingClientRect()
  const now = tray.getBoundingClientRect()
  const current = Number(tray.dataset.pin || 0)
  const natural = now.left - current
  let offset = left == null ? 0 : left - natural
  if (area && left != null) {
    const lo = area.left + TRAY_SIDE - natural, hi = area.right - TRAY_SIDE - now.width - natural
    offset = hi >= lo ? clamp(offset, lo, hi) : 0
  }
  tray.dataset.pin = String(offset)
  tray.style.transform = offset ? `translateX(${offset.toFixed(2)}px)` : ''
}

/**
 * Where the row scrolls to so *slot*, grown to *W*, shows in full clear of the edge fades.
 * The stop is a resting place of the row (a card's edge at the fade), so the card the
 * row then cuts shows under the fade, never as the empty end of a card.
 */
export function revealTarget(strip: HTMLElement, slot: HTMLElement, w0: number, W: number): number {
  const from = strip.scrollLeft
  const max = strip.scrollWidth + (W - w0) - strip.clientWidth
  if (max <= 0.5) return from
  const a = strip.getBoundingClientRect(), b = slot.getBoundingClientRect()
  const l = a.left + EDGE_FADE_PX, r = a.right - EDGE_FADE_PX
  const step = w0 + GAP
  const rest = (k: number) => Math.max(0, ROW_BLEED_PX + k * step - EDGE_FADE_PX)
  let to = from
  if (W > r - l) to = from + b.left - a.left
  else if (b.left < l) to = rest(Math.floor((from - (l - b.left) + EDGE_FADE_PX - ROW_BLEED_PX) / step))
  else if (b.left + W > r) {
    const need = from + (b.left + W - r)
    to = rest(Math.ceil((need + EDGE_FADE_PX - ROW_BLEED_PX) / step))
    // A row too narrow to rest there with the whole card in view stops at the card.
    if (b.left - (to - from) < l) to = need
  }
  return clamp(to, 0, max)
}

/** Put a lifted card on its slot: *w* wide, *h* tall, bottom on the row's bottom, inside the tray. */
export function placeOnSlot(p: CardParts, w: number, h: number): void {
  const T = p.tray.getBoundingClientRect(), S = p.slot.getBoundingClientRect()
  // The card is placed in its offset parent's box (the row's frame), the tray only bounds it.
  const C = ((p.card.offsetParent as HTMLElement | null) ?? p.tray).getBoundingClientRect()
  const lo = T.left + TRAY_PAD.left, hi = T.right - TRAY_PAD.right - w
  const l = (hi >= lo ? clamp(S.left, lo, hi) : T.left + (T.width - w) / 2) - C.left
  Object.assign(p.card.style, {
    position: 'absolute', left: `${l.toFixed(2)}px`, top: `${(S.bottom - C.top - h).toFixed(2)}px`,
    width: `${w.toFixed(2)}px`, height: `${h.toFixed(2)}px`, zIndex: '2',
  })
}

/** Back in the row with nothing the motions set left on it. */
export function rest(p: CardParts): void {
  for (const k of ['position', 'left', 'top', 'width', 'height', 'zIndex', 'visibility'] as const) p.card.style[k] = ''
  if (p.title) for (const k of TITLE_KEYS) p.title.style[k] = ''
  p.slot.style.width = ''
  p.slot.style.marginRight = ''
}

const TITLE_KEYS = ['left', 'top', 'width', 'fontSize', 'lineHeight', 'whiteSpace', 'textOverflow', 'opacity'] as const

/** Where a title sits in the card's box and how it is set: the small one's, or the open heading's. */
interface TitleBox { l: number; t: number; w: number; fs: number; lh: number }

function titleBox(el: HTMLElement): TitleBox {
  const cs = getComputedStyle(el), fs = parseFloat(cs.fontSize) || 12
  return { l: el.offsetLeft, t: el.offsetTop, w: el.offsetWidth, fs, lh: parseFloat(cs.lineHeight) || fs * 1.25 }
}

/** The two places of the card's one title: at rest and open. */
function titleEnds(p: CardParts): [TitleBox, TitleBox] | null {
  const a = p.small?.querySelector<HTMLElement>('[data-title-slot]'), b = p.large?.querySelector<HTMLElement>('[data-title-slot]')
  return p.title && a && b ? [titleBox(a), titleBox(b)] : null
}

/**
 * The title at *k* (0 rest, 1 open): one node that moves and grows between the small
 * card's title and the open heading, so its left edge and first line never step. It
 * keeps to one line while it moves and wraps like the heading only once the card is open.
 */
function titleAt(p: CardParts, ends: [TitleBox, TitleBox] | null, k: number, settled: boolean): void {
  if (!p.title || !ends) return
  const [a, b] = ends
  Object.assign(p.title.style, {
    left: `${lerp(a.l, b.l, k).toFixed(2)}px`, top: `${lerp(a.t, b.t, k).toFixed(2)}px`, width: `${lerp(a.w, b.w, k).toFixed(2)}px`,
    fontSize: `${lerp(a.fs, b.fs, k).toFixed(3)}px`, lineHeight: `${lerp(a.lh, b.lh, k).toFixed(3)}px`,
    whiteSpace: settled ? 'normal' : 'nowrap', textOverflow: settled ? 'clip' : 'ellipsis',
  })
}

function faces(p: CardParts, w: number, W: number, smallOp: number, largeOp: number, k: number): void {
  if (p.small) p.small.style.opacity = smallOp.toFixed(3)
  if (p.large) {
    p.large.style.opacity = largeOp.toFixed(3)
    p.large.style.transform = `scale(${(w / W).toFixed(4)})`
  }
  if (p.rider) {
    const size = lerp(RIDER.size, RIDER.openSize, k)
    Object.assign(p.rider.style, {
      width: `${size}px`, height: `${size}px`, left: `${lerp(RIDER.left, RIDER.openLeft, k)}px`, top: `${lerp(RIDER.top, RIDER.openTop, k)}px`,
    })
  }
}

export interface OpenSize {
  /** The resting width of a card, and the open one's. */
  w0: number
  W: number
  /** The open card's height. */
  H: number
}

/** Open *p*'s card: its slot grows to the open width while the card grows on it. */
export function openCard(p: CardParts, { w0, W, H }: OpenSize, reduced: boolean, done?: () => void): Motion {
  const left0 = p.tray.getBoundingClientRect().left
  const scroll0 = p.strip.scrollLeft
  const scrollTo = revealTarget(p.strip, p.slot, w0, W)
  p.slot.dataset.scroll = String(scroll0)
  if (p.large) p.large.style.width = `${W}px`
  const ends = titleEnds(p)
  return run(OPEN_MS, reduced, v => {
    const w = lerp(w0, W, v)
    p.slot.style.width = `${w.toFixed(2)}px`
    pinTray(p.tray, left0)
    p.strip.scrollLeft = lerp(scroll0, scrollTo, v)
    placeOnSlot(p, w, lerp(SMALL_H, H, v))
    // The small face gives way only once the open face is coming in, so no frame shows an empty card.
    faces(p, w, W, 1 - win(v, OPEN_FACE_IN[0], OPEN_FACE_IN[0] + 0.2), win(v, OPEN_FACE_IN[0], OPEN_FACE_IN[1]), v)
    titleAt(p, ends, v, v >= 1)
  }, () => { titleAt(p, ends, 1, true); done?.() })
}

/**
 * The reverse: the card goes back to its place and the tray to its centred place. With
 * *switching*, another card opens in the same frames and owns the tray's place and the
 * row's scroll, so this one leaves both alone.
 */
export function closeCard(p: CardParts, { w0, W, H }: OpenSize, reduced: boolean, done?: () => void, switching = false): Motion {
  const scroll0 = p.strip.scrollLeft
  const back = Number(p.slot.dataset.scroll ?? scroll0)
  const pin0 = Number(p.tray.dataset.pin || 0)
  const ends = titleEnds(p)
  return run(CLOSE_MS, reduced, v => {
    const w = lerp(W, w0, v)
    p.slot.style.width = `${w.toFixed(2)}px`
    if (!switching) {
      p.strip.scrollLeft = lerp(scroll0, back, v)
      p.tray.dataset.pin = String(lerp(pin0, 0, v))
      p.tray.style.transform = `translateX(${lerp(pin0, 0, v).toFixed(2)}px)`
    }
    placeOnSlot(p, w, lerp(H, SMALL_H, v))
    faces(p, w, W, win(v, 0.4, 1), 1 - win(v, CLOSE_FACE_OUT[0], CLOSE_FACE_OUT[1]), 1 - v)
    titleAt(p, ends, 1 - v, false)
  }, () => {
    rest(p)
    if (!switching) {
      p.tray.style.transform = ''
      p.tray.dataset.pin = '0'
    }
    faces(p, w0, W, 1, 0, 0)
    done?.()
  })
}

/**
 * The row closes the place an answered card left: the slot and the gap after it shrink
 * to nothing together, so the cards on its right move with its right edge and no gap
 * opens, while the tray slides from where it was pinned to its centred place.
 */
export function slideOut(tray: HTMLElement, slot: HTMLElement, reduced: boolean, done: () => void): Motion {
  const W0 = slot.getBoundingClientRect().width
  const pin0 = Number(tray.dataset.pin || 0)
  return run(SLIDE_MS, reduced, v => {
    const tot = (W0 + GAP) * (1 - v)
    slot.style.width = `${Math.max(0, tot - GAP).toFixed(2)}px`
    slot.style.marginRight = `${Math.min(0, tot - GAP).toFixed(2)}px`
    const off = lerp(pin0, 0, v)
    tray.dataset.pin = String(off)
    tray.style.transform = off ? `translateX(${off.toFixed(2)}px)` : ''
  }, done)
}
