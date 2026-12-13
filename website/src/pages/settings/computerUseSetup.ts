/**
 * The pure half of Computer Use setup: which view a setup document asks for,
 * which steps a platform walks, how long the dialog may wait for a state to
 * move, and how System Settings is opened. No React here, so every rule is
 * asserted directly.
 *
 * The document comes from `GET /api/computer-use/setup` and is the only source
 * of truth for state and steps; the macOS grant readings come from the config
 * payload's out-of-process probe (`grantStep`). The dialog never decides on its
 * own that something is granted or ready; it renders what the two say and offers
 * the one action that moves it forward.
 */

import type { ComputerUsePermissions, ComputerUseSetupDoc, ComputerUseSetupState, ComputerUseSetupStep } from '../../api/client'
import type { ComputerUseResponsibleApp } from '../../api/client/browserAndComputerUse'

/** macOS System Settings deep links for the two privacy panes. Byte-equal to the
 *  two URLs the desktop app's external-scheme allowlist accepts
 *  (`electron/external-scheme.js`); any other URL is refused there. */
const PANES = {
  accessibility: { url: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility' },
  screen_recording: { url: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture' },
} as const
export const PANE_URL = {
  accessibility: PANES.accessibility.url,
  screen_recording: PANES.screen_recording.url,
} as const

export type SetupPane = keyof typeof PANE_URL

/** Hand a System Settings deep link to the OS.
 *
 *  MUST be `window.open`, not `window.location.href`. The dashboard renders
 *  inside an instance <iframe>, and a FRAME navigation is governed by the CSP
 *  `frame-src` directive, which names no custom scheme, so assigning
 *  `location.href` to an `x-apple.systempreferences:` URL is refused and the
 *  button is a dead click in the desktop app. `window.open` is a new top-level
 *  request: the browser hands it to the OS, and in Electron it reaches the main
 *  process's `setWindowOpenHandler`, which forwards the allowlisted URL to
 *  `shell.openExternal`.
 *
 *  Called ONLY from a click handler. Nothing in setup opens System Settings on
 *  its own: not a state change, not a poll, not reopening the dialog.
 */
export function openSystemSettings(pane: SetupPane): void {
  // `noopener` keeps the opened context from holding a handle on the dashboard.
  window.open(PANE_URL[pane], '_blank', 'noopener,noreferrer')
}

/** What the desktop app answered when asked to have macOS ask for a grant
 *  (`electron/computer-use-grant.js`). A closed set: the page maps each one to
 *  its own words, and anything else reads as `unsupported`. */
export const GRANT_ANSWERS = ['asked', 'already_granted', 'already_asked', 'not_owner', 'no_click', 'unsupported'] as const
export type GrantAnswer = (typeof GRANT_ANSWERS)[number]

/** Catalog key for each answer, one line each, on the card and in the dialog. */
export const GRANT_ANSWER_KEY: Record<GrantAnswer, string> = {
  asked: 'pages.settings.computerUseSetup.grant_asked',
  already_granted: 'pages.settings.computerUseSetup.grant_already_granted',
  already_asked: 'pages.settings.computerUseSetup.grant_already_asked',
  not_owner: 'pages.settings.computerUseSetup.grant_not_owner',
  no_click: 'pages.settings.computerUseSetup.grant_no_click',
  unsupported: 'pages.settings.computerUseSetup.grant_unsupported',
}

/** The answers where the app refused the click or could not ask, so macOS asked
 *  nothing: they show as an error. `no_click` is one, since the app's input check
 *  refused the call. `asked`, `already_granted` and `already_asked` are status:
 *  macOS asked, now or earlier in this run, or the grant is already on. */
const FAILED_GRANT_ANSWERS: ReadonlySet<GrantAnswer> = new Set<GrantAnswer>(['not_owner', 'no_click', 'unsupported'])

export function grantAnswerFailed(answer: GrantAnswer): boolean {
  return FAILED_GRANT_ANSWERS.has(answer)
}

/** Whether this window can ask macOS for Accessibility: the macOS desktop app,
 *  on a gateway on this machine. Plain browsers and remote windows have no
 *  bridge, and keep only the Open System Settings button. */
export function canRequestGrant(): boolean {
  return typeof window.computerUseGrantAPI?.ask === 'function'
}

/** Ask the desktop app to have macOS ask for Accessibility.
 *
 *  Called ONLY from a click handler. The app refuses a call no real click in
 *  this window came just before, so a call from anywhere else asks nothing and
 *  answers `no_click`. A missing bridge, a refusal and an answer outside the set
 *  all read as `unsupported`. */
export async function requestGrant(grant: 'accessibility'): Promise<GrantAnswer> {
  const api = window.computerUseGrantAPI
  if (!api) return 'unsupported'
  try {
    const answer: unknown = await api.ask(grant)
    return (GRANT_ANSWERS as readonly unknown[]).includes(answer) ? (answer as GrantAnswer) : 'unsupported'
  } catch {
    return 'unsupported'
  }
}

/** Whether the desktop app can quit and reopen itself from this window, and that
 *  quit ends the gateway this window shows: it has the plain relaunch Settings >
 *  About uses (`window.updateAPI.relaunch`), its local-dashboard gate accepts
 *  this window (`canRelaunch`), and it started that gateway itself
 *  (`window.gatewayRestartAPI.available`, the check About's Restart gateway
 *  uses: the main window, on a gateway this app spawned). An app that only
 *  adopted the gateway leaves it running when it quits. A shell without any of
 *  the three calls, a refusal, and any answer but `true` read as no. */
export async function canRelaunchApp(): Promise<boolean> {
  const api = window.updateAPI
  const gateway = window.gatewayRestartAPI
  if (typeof api?.relaunch !== 'function' || typeof api.canRelaunch !== 'function') return false
  if (typeof gateway?.available !== 'function') return false
  try {
    return (await api.canRelaunch()) === true && (await gateway.available()) === true
  } catch {
    return false
  }
}

/** Have the desktop app quit and reopen itself, which stops the gateway it
 *  started and starts a new one. Called ONLY from a click handler. True when the
 *  app took it; false when there is no relaunch, it refused, or the call failed. */
export async function relaunchApp(): Promise<boolean> {
  const relaunch = window.updateAPI?.relaunch
  if (typeof relaunch !== 'function') return false
  try {
    return (await relaunch())?.ok !== false
  } catch {
    return false
  }
}

/** Every state, in contract order. Tests iterate it so a new state cannot ship
 *  without a view. */
export const SETUP_STATES: readonly ComputerUseSetupState[] = [
  'disabled',
  'not_configured',
  'installing',
  'install_failed',
  'validating',
  'ready',
  'temporarily_unavailable',
  'unsupported',
  'error',
]

/** What the dialog shows for a document. */
export type SetupView =
  | 'intro'
  | 'install'
  | 'installing'
  | 'install_failed'
  | 'verify'
  | 'permission'
  | 'ready'
  | 'unavailable'
  | 'session0'
  | 'no_desktop'
  | 'unsupported'
  | 'error'

/** A macOS permission step the dialog walks: a grant that reads missing,
 *  Accessibility before Screen Recording, then one restart once the person turned
 *  Screen Recording on, because macOS applies that grant only to an app started
 *  after it. */
export type GrantStep = 'accessibility' | 'screen_recording' | 'restart'

/** Where the setup document leaves room for the permission steps: the built-in
 *  macOS driver at its desktop check, current or failed (no check runs and none
 *  passed, so a restart loses nothing). A plain Ready there is a passed check for
 *  this install, which wins over a grant reading: the probe runs in a child
 *  process, and macOS can read it `missing` while the gateway holds the grant.
 *  Every other document keeps its own view: a running check, a missing session,
 *  a turned-off feature. */
function atGrantCheck(doc: ComputerUseSetupDoc): boolean {
  if (doc.platform !== 'macos' || doc.driver.kind !== 'native') return false
  const verify = doc.steps.find(step => step.id === 'verify')?.status
  if (doc.state === 'not_configured' && verify === 'current') return true
  return doc.state === 'error' && doc.problem?.code === 'verify_failed'
}

/** The one readiness derivation for the macOS grants: the card's badge
 *  (`readinessFor`) and the dialog's view (`viewFor`) both come from it, so they
 *  cannot disagree. `permissions` is the config payload's out-of-process probe,
 *  which is advisory: the step's view keeps Run check, and a passed check makes
 *  setup Ready whatever the probe reads. `screenRecordingTurnedOn` is true once
 *  the dialog saw Screen Recording read missing and then granted; only the dialog
 *  knows that, so only its view shows the restart step. */
export function grantStep(
  doc: ComputerUseSetupDoc,
  permissions: ComputerUsePermissions | undefined,
  screenRecordingTurnedOn = false,
): GrantStep | null {
  if (!permissions || !atGrantCheck(doc)) return null
  if (permissions.accessibility === 'missing') return 'accessibility'
  if (permissions.screen_recording === 'missing') return 'screen_recording'
  if (screenRecordingTurnedOn && permissions.screen_recording === 'granted') return 'restart'
  return null
}

/** How often the dialog re-reads the grants while it shows a missing one, and
 *  for how long at most after its last click. The same cadence and bound as the
 *  card's poll (`permissionPollInterval` in `ComputerUsePanel.tsx`): both read
 *  one query, so their reads land together and each tick spawns one probe. */
export const GRANT_POLL_MS = 5000
export const GRANT_POLL_MAX_MS = 180_000

export function grantPollInterval(step: GrantStep | null, since: number, now: number): number | false {
  if (step !== 'accessibility' && step !== 'screen_recording') return false
  if (now - since >= GRANT_POLL_MAX_MS) return false
  return GRANT_POLL_MS
}

/** Map a document to the one view that answers it. Total over the contract's
 *  states. A permission step (`grantStep`) comes first. The backend reports
 *  Session 0 and a missing desktop (macOS, Windows or Linux) as
 *  `temporarily_unavailable`; `session.kind` gives each its own view instead of
 *  "the driver is not answering", whose Restart driver cannot fix a missing
 *  session (and does nothing at all for the built-in driver). */
export function viewFor(
  doc: ComputerUseSetupDoc,
  permissions?: ComputerUsePermissions,
  screenRecordingTurnedOn = false,
): SetupView {
  if (grantStep(doc, permissions, screenRecordingTurnedOn) !== null) return 'permission'
  switch (doc.state) {
    case 'disabled':
      return 'intro'
    case 'not_configured':
      // Installed but never checked: the backend reports not_configured with
      // the verify step current, and the answer is Run check, not another
      // download.
      return doc.steps.some(s => s.id === 'verify' && s.status === 'current') ? 'verify' : 'install'
    case 'installing':
      return 'installing'
    case 'install_failed':
      return 'install_failed'
    case 'validating':
      return 'verify'
    case 'ready':
      return 'ready'
    case 'temporarily_unavailable':
      if (doc.session.kind === 'session0') return 'session0'
      if (doc.platform !== 'unknown' && doc.session.kind === 'none') return 'no_desktop'
      return 'unavailable'
    case 'unsupported':
      return 'unsupported'
    case 'error':
    default:
      return 'error'
  }
}

/** The step list the progress rail shows. The document's own steps win; a
 *  document that carries none (an early error, a backend that has not run yet)
 *  gets its driver's standard walk, all pending. An early error names no driver,
 *  so it gets the built-in driver's walk, the default everywhere. The open-source
 *  driver installs, checks the session and runs a desktop check. The built-in
 *  driver installs nothing: on Linux and macOS it runs a desktop check, and on
 *  Windows it runs none yet, so its walk is Ready alone; the macOS grants are
 *  advisory rows on the card. */
export function stepsFor(doc: ComputerUseSetupDoc): ComputerUseSetupStep[] {
  if (doc.steps.length > 0) return doc.steps
  let ids: ComputerUseSetupStep['id'][] = ['ready']
  if (doc.driver.kind === 'upstream') ids = ['install', 'session', 'verify', 'ready']
  else if (doc.platform === 'linux' || doc.platform === 'macos') ids = ['verify', 'ready']
  return ids.map(id => ({ id, status: 'pending' }))
}

/** Whether the document's driver runs a desktop check (Run check): the
 *  open-source driver, and the built-in driver on Linux and macOS. The built-in
 *  Windows driver runs none yet, so its verify step does not apply. */
export function runsDesktopCheck(doc: ComputerUseSetupDoc): boolean {
  return doc.driver.kind === 'upstream' || (doc.driver.kind === 'native' && (doc.platform === 'linux' || doc.platform === 'macos'))
}

/** Catalog key for a step's label. A flat record of literal keys so the i18n
 *  key checker can resolve every one. The `session` step has one label on every
 *  platform. */
const STEP_LABEL_KEY: Record<string, string> = {
  install: 'pages.settings.computerUseSetup.step_install',
  session: 'pages.settings.computerUseSetup.step_session',
  verify: 'pages.settings.computerUseSetup.step_verify',
  ready: 'pages.settings.computerUseSetup.step_ready',
}

/** Catalog key for each desktop session kind. A flat record of literal keys so
 *  the i18n key checker can resolve every one. */
const SESSION_KIND_KEY: Record<ComputerUseSetupDoc['session']['kind'], string> = {
  x11: 'pages.settings.computerUseSetup.session_x11',
  wayland: 'pages.settings.computerUseSetup.session_wayland',
  windows_interactive: 'pages.settings.computerUseSetup.session_windows_interactive',
  session0: 'pages.settings.computerUseSetup.session_session0',
  aqua: 'pages.settings.computerUseSetup.session_aqua',
  none: 'pages.settings.computerUseSetup.session_none',
}

export function sessionKindKey(kind: ComputerUseSetupDoc['session']['kind']): string {
  return Object.prototype.hasOwnProperty.call(SESSION_KIND_KEY, kind) ? SESSION_KIND_KEY[kind] : SESSION_KIND_KEY.none
}

export function stepLabelKey(id: string): string {
  return Object.prototype.hasOwnProperty.call(STEP_LABEL_KEY, id) ? STEP_LABEL_KEY[id] : STEP_LABEL_KEY.verify
}

/** States in which the backend is busy on its own and the dialog should look
 *  again shortly. Every other state waits for the user. */
const MOVING_STATES = new Set<ComputerUseSetupState>(['installing', 'validating'])

/** How often to read the document while waiting, and for how long at most.
 *  Each read re-detects the desktop session and reads the driver's state, so the
 *  wait is bounded: past the bound the dialog stops and offers Check again, and the
 *  view says it is taking longer than expected. Install gets longer because it
 *  downloads and verifies an archive. */
export const SETUP_POLL_MS = 2000
export const SETUP_POLL_MAX_MS = 120_000
export const SETUP_INSTALL_POLL_MAX_MS = 300_000

function waitBound(state: ComputerUseSetupState): number {
  return state === 'installing' ? SETUP_INSTALL_POLL_MAX_MS : SETUP_POLL_MAX_MS
}

/** Next read of the document, or `false` to stop. Only the states the backend
 *  moves on its own are re-read. `since` is when the current wait began (the
 *  last user action or state change), so a Check again starts a fresh window. */
export function setupPollInterval(
  state: ComputerUseSetupState | undefined,
  since: number,
  now: number,
): number | false {
  if (state === undefined || !MOVING_STATES.has(state)) return false
  if (now - since >= waitBound(state)) return false
  return SETUP_POLL_MS
}

/** True once a moving state has outlasted its bound: the view swaps its
 *  spinner for "taking longer than expected" and a Check again button, the
 *  same moment the polling stops. */
export function waitExpired(state: ComputerUseSetupState | undefined, since: number, now: number): boolean {
  if (state === undefined || !MOVING_STATES.has(state)) return false
  return now - since >= waitBound(state)
}

/** Settings panel readiness summary. */
export type Readiness =
  | 'off'
  | 'ready'
  | 'needs_permission'
  | 'needs_setup'
  | 'attention'
  | 'unavailable'

/** The one place the card's status badge is derived. A plain Ready is shown
 *  only when nothing is wrong: the state is `ready` and there is no `problem`. On
 *  the built-in macOS driver that state is a passed check, so no grant reading
 *  in `permissions` (the config payload's out-of-process probe) turns it into
 *  anything else. A missing grant reads Needs permission wherever the dialog
 *  shows its permission step (`grantStep`). Otherwise the badge names the
 *  specific short status, so it never sits above a problem. */
export function readinessFor(doc: ComputerUseSetupDoc, permissions: ComputerUsePermissions): Readiness {
  if (grantStep(doc, permissions) !== null) return 'needs_permission'
  switch (doc.state) {
    case 'disabled':
      return 'off'
    case 'ready':
      return doc.problem ? 'attention' : 'ready'
    case 'unsupported':
      // The open-source driver chosen on a Mac: the Mac is supported, the choice
      // is not, and the dialog offers the built-in driver.
      return doc.platform === 'macos' && doc.driver.kind === 'upstream' ? 'attention' : 'unavailable'
    case 'install_failed':
    case 'temporarily_unavailable':
    case 'error':
      return 'attention'
    default:
      return 'needs_setup'
  }
}

/** The query string the chat affordance uses to open the dialog on arrival. */
export const SETUP_QUERY_PARAM = 'setup'

/** The i18n key for the reason the system (endpoint security software) stopped
 *  the upstream driver at launch, or null. On the native driver the text says
 *  Computer Use keeps working on it; elsewhere it replaces the English
 *  `user_action` and names the built-in driver to step back to. Only the
 *  open-source driver is blocked, and it runs only on Linux and Windows, which
 *  both have the built-in driver. Pass `{ how: doc.blocked }` when translating. */
export function blockedKey(doc: ComputerUseSetupDoc): string | null {
  if (!doc.blocked) return null
  return doc.driver.kind === 'native'
    ? 'pages.settings.computerUseSetup.upstream_blocked_native'
    : 'pages.settings.computerUseSetup.driver_blocked'
}

/** The `permissions.responsible` kinds that name the app holding the grants. A
 *  `self` answer names none: its name is only the app to reopen. */
const HOLDER_KINDS = ['this_app', 'terminal', 'other_app', 'program'] as const
export type HolderKind = (typeof HOLDER_KINDS)[number]

export function isHolderKind(kind: string | undefined): kind is HolderKind {
  return (HOLDER_KINDS as readonly (string | undefined)[]).includes(kind)
}

/** The name of the app macOS holds responsible for the grants, or '' when it
 *  names none. */
export function holderName(responsible: ComputerUseResponsibleApp | undefined): string {
  return isHolderKind(responsible?.kind) ? (responsible?.name ?? '') : ''
}

/** What a dialog permission step asks the person to do, from macOS's answer:
 *  - `turn_on`: switch the grant on for the holder macOS named;
 *  - `reopen`: quit and reopen the named app. The restart step asks it of the
 *    holder; a `self` answer asks it on every step, because macOS holds Kiro
 *    Crew's own program responsible and no other app can take the grant;
 *  - `start_again`: a `self` answer with no app named (a background service):
 *    start Kiro Crew from the desktop app or a terminal that stays open;
 *  - `unknown`: macOS named no app: the app that started Kiro Crew. */
export type StepAsk = { kind: 'turn_on' | 'reopen'; name: string } | { kind: 'start_again' | 'unknown' }

export function stepAsk(step: GrantStep, responsible: ComputerUseResponsibleApp | undefined): StepAsk {
  const holder = holderName(responsible)
  if (holder) return { kind: step === 'restart' ? 'reopen' : 'turn_on', name: holder }
  if (responsible?.kind === 'self') return responsible.name ? { kind: 'reopen', name: responsible.name } : { kind: 'start_again' }
  return { kind: 'unknown' }
}

/** The i18n key for the one step a failed desktop check on the built-in macOS
 *  driver shows instead of the check's own reason, or null. That reason is the
 *  backend's English for the CLI and the agent (an empty accessibility tree, a
 *  capture that brought no image); on a Mac its fix is the two grants, so the
 *  card's Diagnostics keeps the reason and the notice says what to do. On Linux
 *  the reason names what to fix (a window to open, the accessibility bus), so it
 *  stays the notice. */
export function checkFailedKey(doc: ComputerUseSetupDoc): string | null {
  if (doc.platform !== 'macos' || doc.driver.kind !== 'native' || doc.problem?.code !== 'verify_failed') return null
  return 'pages.settings.computerUseSetup.verify_failed_macos'
}

/** The reason of the document's current problem, for `ErrorNotice`, or null when
 *  nothing is wrong. A launch the system blocked uses the localized reason
 *  (`blockedMessage`), and a failed macOS check its localized step
 *  (`checkFailedMessage`, from `checkFailedKey`); otherwise the problem's own
 *  message. The backend's next step (`user_action`) is never added: it is English
 *  for the CLI and the agent, and the view's heading and buttons already say what
 *  to do. */
export function problemText(doc: ComputerUseSetupDoc, blockedMessage: string | null, checkFailedMessage: string | null = null): string | null {
  const problem = doc.problem
  if (!problem) return null
  if (blockedMessage && (problem.code === 'install_blocked' || problem.code === 'launch_blocked')) return blockedMessage
  if (checkFailedMessage && checkFailedKey(doc)) return checkFailedMessage
  return problem.message || null
}
