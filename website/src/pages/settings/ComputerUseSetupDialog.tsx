import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CircleAlert, ExternalLink, LoaderCircle } from 'lucide-react'
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { Btn } from '../../components/ui'
import AgentSpecNotRewrittenNotice, { agentSpecNotRewritten } from '../../components/AgentSpecNotRewrittenNotice'
import ErrorNotice from '../../components/ErrorNotice'
import { api } from '../../api/client'
import type { ComputerUseConfigData, ComputerUseSetupAction, ComputerUseSetupDoc, ComputerUseSetupStep } from '../../api/client'
import type { ComputerUseSessionCause } from '../../api/client/browserAndComputerUse'
import { withReason } from '../../i18n/format'
import { i18nT } from '../../i18n/t'
import { COMPUTER_USE_SETUP_QK, useComputerUseSetupAction, useComputerUseSetupQuery } from '../../hooks/useComputerUseSetup'
import { useAppSelector } from '../../store'
import {
  sessionKindKey,
  setupPollInterval,
  stepLabelKey,
  stepsFor,
  viewFor,
  waitExpired,
  blockedKey,
  canRelaunchApp,
  checkFailedKey,
  canRequestGrant,
  grantPollInterval,
  grantStep,
  holderName,
  openSystemSettings,
  problemText,
  relaunchApp,
  stepAsk,
  SETUP_INSTALL_POLL_MAX_MS,
  SETUP_POLL_MAX_MS,
  type GrantStep,
  type SetupPane,
  type SetupView,
  type StepAsk,
} from './computerUseSetup'
import { GrantAnswerLine, useAccessibilityAsk } from './ComputerUseSetupStatus'

const CONFIG_QK = ['computer-use-config']

/** Catalog keys for the screen-reader status of each step. Literal keys so the
 *  i18n key checker resolves them. */
const STEP_STATUS_KEY: Record<ComputerUseSetupStep['status'], string> = {
  done: 'pages.settings.computerUseSetup.step_status_done',
  current: 'pages.settings.computerUseSetup.step_status_current',
  pending: 'pages.settings.computerUseSetup.step_status_pending',
  failed: 'pages.settings.computerUseSetup.step_status_failed',
  not_applicable: 'pages.settings.computerUseSetup.step_status_not_applicable',
}

/** The no-desktop body on a Mac, one per refusal cause. Literal keys so the i18n
 *  key checker resolves them. */
const MAC_NO_DESKTOP_BODY: Record<ComputerUseSessionCause, string> = {
  nobody_signed_in: 'pages.settings.computerUseSetup.no_desktop_body_macos_nobody_signed_in',
  other_user_at_console: 'pages.settings.computerUseSetup.no_desktop_body_macos_other_user_at_console',
  outside_window_server: 'pages.settings.computerUseSetup.no_desktop_body_macos_outside_window_server',
}

/** The heading of each macOS permission step, with and without the app's name.
 *  Literal keys so the i18n key checker resolves them. */
const PERMISSION_TITLE: Record<GrantStep, { plain: string; named: string }> = {
  accessibility: {
    plain: 'pages.settings.computerUseSetup.permission_title_accessibility',
    named: 'pages.settings.computerUseSetup.permission_title_accessibility_named',
  },
  screen_recording: {
    plain: 'pages.settings.computerUseSetup.permission_title_screen_recording',
    named: 'pages.settings.computerUseSetup.permission_title_screen_recording_named',
  },
  restart: {
    plain: 'pages.settings.computerUseSetup.permission_title_restart',
    named: 'pages.settings.computerUseSetup.permission_title_restart_named',
  },
}

/** A permission step's heading: what the person does, from macOS's answer
 *  (`stepAsk`). A `self` answer's fix is the heading on every step, since no app
 *  can take the grant then. */
function permissionTitle(step: GrantStep, ask: StepAsk): string {
  switch (ask.kind) {
    case 'turn_on':
      return i18nT(PERMISSION_TITLE[step].named, { name: ask.name })
    case 'reopen':
      return i18nT(PERMISSION_TITLE.restart.named, { name: ask.name })
    case 'start_again':
      return i18nT('pages.settings.computerUseSetup.permission_title_self')
    default:
      return i18nT(PERMISSION_TITLE[step].plain)
  }
}

/** The progress rail: one row per step, the current one marked for assistive
 *  technology with `aria-current="step"`. */
function StepRail({ doc }: { doc: ComputerUseSetupDoc }) {
  const steps = stepsFor(doc).filter(s => s.status !== 'not_applicable')
  return (
    <ol aria-label={i18nT('pages.settings.computerUseSetup.progress_label')} className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0" data-testid="cu-setup-steps">
      {steps.map(step => {
        const tone =
          step.status === 'done' ? 'text-ok-text' : step.status === 'current' ? 'text-text-strong font-semibold' : step.status === 'failed' ? 'text-danger-text' : 'text-muted'
        return (
          <li key={step.id} aria-current={step.status === 'current' ? 'step' : undefined} className={`inline-flex items-center gap-1 text-[12px] ${tone}`} data-step={step.id} data-status={step.status}>
            {step.status === 'done' ? <Check size={12} aria-hidden="true" /> : step.status === 'failed' ? <CircleAlert size={12} aria-hidden="true" /> : <span aria-hidden="true">•</span>}
            <span>{i18nT(stepLabelKey(step.id))}</span>
            <span className="sr-only">{i18nT(STEP_STATUS_KEY[step.status] ?? STEP_STATUS_KEY.pending)}</span>
          </li>
        )
      })}
    </ol>
  )
}

/** Quit and reopen from the restart step, where the desktop app holds the grants
 *  and its own relaunch accepts this window. The app is asked only while
 *  `wanted`, and relaunches only from the button's click; `onRefused` runs when
 *  it did not take the click, after which the button is no longer offered. */
function useAppRelaunch(wanted: boolean, onRefused: () => void): { available: boolean; pending: boolean; relaunch: () => void } {
  const [accepted, setAccepted] = useState(false)
  const [refused, setRefused] = useState(false)
  const [pending, setPending] = useState(false)
  useEffect(() => {
    if (!wanted) return
    let live = true
    void canRelaunchApp().then(ok => {
      if (live) setAccepted(ok)
    })
    return () => {
      live = false
    }
  }, [wanted])
  const relaunch = () => {
    setPending(true)
    void relaunchApp().then(ok => {
      // Taken: the app is quitting, so the button stays busy until it does.
      if (ok) return
      setPending(false)
      setRefused(true)
      onRefused()
    })
  }
  return { available: wanted && accepted && !refused, pending, relaunch }
}

function Spinner() {
  return <LoaderCircle size={14} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
}

export interface ComputerUseSetupDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The config snapshot, for the intro's enable and its policy lock. */
  config?: ComputerUseConfigData
}

/**
 * The first-use Computer Use setup dialog.
 *
 * Progressive and resumable: each view answers the setup document's current
 * state, and the progress lives on the server, so closing the dialog at any
 * point loses nothing and reopening it lands on the same step.
 *
 * Two rules this component keeps, each pinned by a test:
 *  - every wait is bounded. A moving state (installing, validating) polls for a
 *    fixed time, then says it is taking longer than expected and offers Check
 *    again. No spinner runs forever;
 *  - "ready" is shown only when the document says `ready`.
 */
export function ComputerUseSetupDialog({ open, onOpenChange, config }: ComputerUseSetupDialogProps) {
  const qc = useQueryClient()
  // When the current wait began. Reset on every state change and on each user
  // action, so Check again starts a fresh bounded window.
  const [since, setSince] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())
  const [actionError, setActionError] = useState('')
  const [sessionsRestarted, setSessionsRestarted] = useState(false)
  // The enable saved, but the agent spec was not rebuilt to carry the tools.
  const [specNotRewritten, setSpecNotRewritten] = useState(false)
  const sinceRef = useRef(since)
  sinceRef.current = since

  const setupQ = useComputerUseSetupQuery({
    enabled: open,
    refetchInterval: doc => setupPollInterval(doc?.state, sinceRef.current, Date.now()),
  })
  const actionMut = useComputerUseSetupAction()
  const enableMut = useMutation({
    mutationFn: () => api.saveComputerUseConfig({ enabled: true }),
    onSuccess: data => {
      qc.setQueryData(CONFIG_QK, data)
      if ((data?.sessions_reset ?? 0) > 0) setSessionsRestarted(true)
      if (data && 'agent_spec_rewritten' in data) setSpecNotRewritten(agentSpecNotRewritten(data))
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: CONFIG_QK })
      void qc.invalidateQueries({ queryKey: COMPUTER_USE_SETUP_QK })
    },
  })

  const doc = setupQ.data

  // The macOS grants: the panel's config query, seeded from its payload and never
  // fetched on open. While a grant is missing the dialog re-reads it at the card's
  // cadence, bounded from its last click, so a switch turned on in System Settings
  // moves it on even after the card's own poll stopped.
  const [grantSince, setGrantSince] = useState(() => Date.now())
  const cfgQ = useQuery<ComputerUseConfigData>({
    queryKey: CONFIG_QK,
    queryFn: api.getComputerUseConfig,
    enabled: open && config !== undefined,
    initialData: config,
    staleTime: Infinity,
    refetchInterval: q => grantPollInterval(doc ? grantStep(doc, q.state.data?.permissions) : null, grantSince, Date.now()),
  })
  const permissions = cfgQ.data?.permissions ?? config?.permissions
  // Screen Recording read missing and then granted while this dialog was open:
  // macOS applies it only once the app has quit and opened again. A new gateway
  // start time in the status push means Kiro Crew started again, which ends that
  // wait; the first start time the dialog learns of is the gateway already running.
  // Set during render, so the reading that turns it on never shows the check first.
  const screenRecording = permissions?.screen_recording
  const [sawScreenRecordingMissing, setSawScreenRecordingMissing] = useState(false)
  const gatewayStart = useAppSelector(s => s.dashboard.status?.start_time)
  const [knownGatewayStart, setKnownGatewayStart] = useState(gatewayStart)
  if (gatewayStart !== undefined && gatewayStart !== knownGatewayStart) {
    setKnownGatewayStart(gatewayStart)
    if (knownGatewayStart !== undefined) setSawScreenRecordingMissing(false)
  } else if (screenRecording === 'missing' && !sawScreenRecordingMissing) setSawScreenRecordingMissing(true)
  const screenRecordingTurnedOn = sawScreenRecordingMissing && screenRecording === 'granted'
  const step = doc ? grantStep(doc, permissions, screenRecordingTurnedOn) : null
  // A new permission step is a new wait.
  useEffect(() => setGrantSince(Date.now()), [step])
  const grantAsk = useAccessibilityAsk(() => setGrantSince(Date.now()))
  const responsible = permissions?.responsible
  const appRelaunch = useAppRelaunch(
    step === 'restart' && responsible?.kind === 'this_app' && holderName(responsible) !== '',
    () => setActionError(i18nT('pages.settings.computerUseSetup.relaunch_failed')),
  )

  const blockedTextKey = doc ? blockedKey(doc) : null
  const blockedMessage = blockedTextKey ? i18nT(blockedTextKey, { how: doc?.blocked ?? '' }) : null
  const checkFailedTextKey = doc ? checkFailedKey(doc) : null
  const problem = doc ? problemText(doc, blockedMessage, checkFailedTextKey ? i18nT(checkFailedTextKey) : null) : null
  /** True when the view's own body already shows `problem`, so it is not repeated. */
  let bodyShowsProblem = false
  const state = doc?.state
  // A check started from a grant step shows the check's own view while it runs:
  // its Allow line and progress. Its answer then picks the view again.
  const checking = actionMut.isPending && actionMut.variables === 'verify'
  const docView: SetupView | undefined = doc ? viewFor(doc, permissions, screenRecordingTurnedOn) : undefined
  const view: SetupView | undefined = docView === 'permission' && step !== 'restart' && checking ? 'verify' : docView

  // A new state is a new wait.
  const lastState = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (state === lastState.current) return
    lastState.current = state
    const t = Date.now()
    setSince(t)
    setNow(t)
  }, [state])

  // Re-render once the current wait's bound passes, so a spinner turns into
  // "taking longer than expected" even though the poll has stopped.
  useEffect(() => {
    if (!open || !state) return
    const bound = state === 'installing' ? SETUP_INSTALL_POLL_MAX_MS : SETUP_POLL_MAX_MS
    const left = since + bound - Date.now()
    if (left <= 0) return
    const timer = window.setTimeout(() => setNow(Date.now()), left + 50)
    return () => window.clearTimeout(timer)
  }, [open, state, since])

  // Move focus to the view's heading when the view changes, so a keyboard or
  // screen-reader user lands on the new step instead of a button that vanished.
  // A new permission step is a new heading too.
  const headingRef = useRef<HTMLHeadingElement>(null)
  const lastView = useRef<string | undefined>(undefined)
  const viewKey = view === 'permission' ? `permission:${step}` : view
  useEffect(() => {
    if (!open) {
      lastView.current = undefined
      return
    }
    if (viewKey && lastView.current && viewKey !== lastView.current) headingRef.current?.focus()
    lastView.current = viewKey
  }, [open, viewKey])

  const busy = actionMut.isPending || enableMut.isPending
  const expired = waitExpired(state, since, now)
  // Only the reads a Check again click started: a poll or a focus read is no
  // action of the button's, so it never shows busy for one.
  const [reading, setReading] = useState(false)
  const readAgain = (...reads: Array<Promise<unknown>>) => {
    setReading(true)
    void Promise.allSettled(reads).then(() => setReading(false))
  }

  const run = (action: ComputerUseSetupAction) => {
    setActionError('')
    const t = Date.now()
    setSince(t)
    setNow(t)
    actionMut.mutate(action, {
      onError: () => setActionError(i18nT('pages.settings.computerUseSetup.action_failed')),
      // Switching driver changes what the Settings page reports as supported.
      onSuccess: () => {
        if (action === 'use_builtin_driver') void qc.invalidateQueries({ queryKey: CONFIG_QK })
      },
    })
  }
  const checkAgain = () => {
    // A failed desktop check is cleared only by checking again for real.
    if (!setupQ.isError && doc?.problem?.code === 'verify_failed') {
      run('verify')
      return
    }
    // Every read re-detects the session and the driver, so Check again is a read.
    setActionError('')
    const t = Date.now()
    setSince(t)
    setNow(t)
    readAgain(setupQ.refetch())
  }
  // Check again on the restart step re-reads the grants and the document; it never
  // runs the check, which would run before the restart.
  const checkGrantsAgain = () => {
    setActionError('')
    setGrantSince(Date.now())
    readAgain(cfgQ.refetch(), setupQ.refetch())
  }
  // Run check on a grant step: the readings are advisory, so the check itself says
  // whether the grants work. The grants are read again beside it.
  const runCheckFromGrant = () => {
    setGrantSince(Date.now())
    void cfgQ.refetch()
    run('verify')
  }
  const enable = () => {
    setActionError('')
    enableMut.mutate(undefined, {
      onError: () => setActionError(i18nT('pages.settings.computerUseSetup.action_failed')),
    })
  }
  const close = () => onOpenChange(false)

  /** The open-source driver was chosen on a Mac, where it is not offered. */
  const macosUpstream = doc?.platform === 'macos' && doc.driver.kind === 'upstream'

  // The upstream driver was blocked at launch: offer the built-in driver as the way
  // forward (the error text names it).
  const builtinBtn =
    blockedMessage ? (
      <Btn type="button" primary onClick={() => run('use_builtin_driver')} disabled={busy} busy={actionMut.isPending && actionMut.variables === 'use_builtin_driver'} data-testid="cu-use-builtin">
        {i18nT('pages.settings.computerUseSetup.use_builtin_action')}
      </Btn>
    ) : null
  const checkAgainBtn = (
    <Btn type="button" onClick={checkAgain} disabled={busy} busy={reading || (actionMut.isPending && actionMut.variables === 'verify')}>
      {i18nT('pages.settings.computerUseSetup.check_again')}
    </Btn>
  )

  let title = ''
  let body: ReactNode = null
  let actions: ReactNode = null

  const waitingLine = (text: string) => (
    <p className="m-0 inline-flex items-center gap-2 text-[13px] text-muted" role="status">
      <Spinner />
      {text}
    </p>
  )
  const slowLine = <p className="m-0 text-[13px] text-warn-text" role="status">{i18nT('pages.settings.computerUseSetup.taking_longer')}</p>

  switch (view) {
    case 'intro': {
      const locked = config?.locked_by_policy === true
      title = i18nT('pages.settings.computerUseSetup.intro_title')
      body = (
        <>
          <p className="m-0">{i18nT('pages.settings.computerUseSetup.intro_body')}</p>
          {locked && <p className="m-0 text-warn-text">{i18nT('pages.settings.computerUseSetup.intro_locked')}</p>}
        </>
      )
      actions = (
        <>
          <Btn type="button" onClick={close}>{i18nT('pages.settings.computerUseSetup.not_now')}</Btn>
          <Btn type="button" primary onClick={enable} disabled={busy || locked} busy={enableMut.isPending}>
            {i18nT('pages.settings.computerUseSetup.turn_on')}
          </Btn>
        </>
      )
      break
    }
    case 'install':
      title = i18nT('pages.settings.computerUseSetup.install_title')
      actions = (
        <Btn type="button" primary onClick={() => run('install')} disabled={busy} busy={actionMut.isPending}>
          {i18nT('pages.settings.computerUseSetup.install_action')}
        </Btn>
      )
      break
    case 'installing':
      title = i18nT('pages.settings.computerUseSetup.installing_title')
      body = expired ? slowLine : waitingLine(i18nT('pages.settings.computerUseSetup.installing_body'))
      actions = expired ? (
        <>
          {checkAgainBtn}
          <Btn type="button" primary onClick={() => run('install')} disabled={busy}>{i18nT('pages.settings.computerUseSetup.retry_install')}</Btn>
        </>
      ) : null
      break
    case 'install_failed':
      title = i18nT('pages.settings.computerUseSetup.install_failed_title')
      // One message: the specific reason (or the block), then the hosts to allow.
      body = <ErrorNotice askAgent message={blockedMessage || withReason(problem, i18nT('pages.settings.computerUseSetup.install_failed_body'))} />
      bodyShowsProblem = true
      actions = (
        <>
          <Btn type="button" primary={!builtinBtn} onClick={() => run('install')} disabled={busy} busy={actionMut.isPending && actionMut.variables === 'install'}>
            {i18nT('pages.settings.computerUseSetup.retry_install')}
          </Btn>
          {builtinBtn}
        </>
      )
      break
    case 'verify': {
      const running = checking
      title = i18nT('pages.settings.computerUseSetup.verify_title')
      // The check's picture is what makes macOS, or a Wayland desktop with the
      // downloaded driver, ask about sharing the screen, and an unanswered question
      // fails the check. The built-in driver captures nothing on Wayland.
      body = (
        <>
          {doc?.platform === 'macos' && doc.driver.kind === 'native' && (
            <p className="m-0" data-testid="cu-verify-allow-macos">
              {i18nT('pages.settings.computerUseSetup.verify_allow_macos')}
            </p>
          )}
          {doc?.session.kind === 'wayland' && doc.driver.kind !== 'native' && (
            <p className="m-0" data-testid="cu-verify-allow-wayland">
              {i18nT('pages.settings.computerUseSetup.wayland_note')}
            </p>
          )}
          {running ? waitingLine(i18nT('pages.settings.computerUseSetup.verify_running')) : expired ? slowLine : null}
        </>
      )
      actions = (
        <Btn type="button" primary onClick={() => run('verify')} disabled={busy} busy={running}>
          {i18nT('pages.settings.computerUseSetup.verify_action')}
        </Btn>
      )
      break
    }
    case 'permission': {
      const current: GrantStep = step ?? 'accessibility'
      const pane: SetupPane = current === 'screen_recording' ? 'screen_recording' : 'accessibility'
      // The heading says what to do and names the app where macOS named one. With
      // no app named, the card's own line says which row to switch on; the restart
      // heading already says which app to reopen.
      const ask = stepAsk(current, responsible)
      title = permissionTitle(current, ask)
      if (current === 'restart') {
        // Only the person can quit and reopen the app, unless the desktop app holds
        // the grants and can quit and reopen itself from this window. Check again
        // reads the grants once more; the check would run before the restart. The
        // heading is the fix for a check that failed here.
        bodyShowsProblem = true
        actions = appRelaunch.available ? (
          <Btn
            type="button"
            primary
            onClick={() => {
              setActionError('')
              appRelaunch.relaunch()
            }}
            disabled={appRelaunch.pending}
            busy={appRelaunch.pending}
            data-testid="cu-permission-relaunch"
          >
            {i18nT('pages.settings.computerUseSetup.quit_and_reopen')}
          </Btn>
        ) : (
          <Btn type="button" onClick={checkGrantsAgain} disabled={busy} busy={reading} data-testid="cu-permission-check-again">
            {i18nT('pages.settings.computerUseSetup.check_again')}
          </Btn>
        )
        break
      }
      // One primary: the desktop app's ask while a click can still have macOS ask,
      // else the pane. Run check stays reachable, since the probe can read a grant
      // missing that works.
      const askable = current === 'accessibility' && canRequestGrant() && grantAsk.offered
      const runCheckBtn = (
        <Btn type="button" onClick={runCheckFromGrant} disabled={busy} busy={checking} data-testid="cu-permission-run-check">
          {i18nT('pages.settings.computerUseSetup.verify_action')}
        </Btn>
      )
      body = (
        <>
          {ask.kind === 'unknown' && (
            <p className="m-0 text-[13px] text-text" data-testid="cu-permission-which-app">
              {i18nT('pages.settings.computerUseSetup.holder_unknown')}
            </p>
          )}
          {/* The dialog holds no draft, so the hand-off cannot lose anything. */}
          {current === 'accessibility' && grantAsk.answer && (
            <GrantAnswerLine answer={grantAsk.answer} handoff testId="cu-permission-grant-answer" className="text-[13px]" />
          )}
          {/* The ask and the pane hold the footer, so Run check keeps a row of its own. */}
          {askable && <div>{runCheckBtn}</div>}
        </>
      )
      const openBtn = (
        <Btn
          type="button"
          primary={!askable}
          onClick={() => {
            openSystemSettings(pane)
            setGrantSince(Date.now())
          }}
          data-testid={`cu-permission-open-${pane}`}
        >
          {i18nT('pages.settings.computerUseSetup.open_settings')}
          <ExternalLink size={13} aria-hidden="true" />
        </Btn>
      )
      actions = askable ? (
        <>
          {openBtn}
          <Btn type="button" primary onClick={grantAsk.ask} disabled={grantAsk.asking} busy={grantAsk.asking} data-testid="cu-permission-ask-accessibility">
            {i18nT('pages.settings.computerUseSetup.ask_accessibility')}
          </Btn>
        </>
      ) : (
        <>
          {runCheckBtn}
          {openBtn}
        </>
      )
      break
    }
    case 'ready':
      title = i18nT('pages.settings.computerUseSetup.ready_title')
      actions = (
        <Btn type="button" primary onClick={close}>
          {i18nT('pages.settings.computerUseSetup.done')}
        </Btn>
      )
      break
    case 'unavailable':
      // A launch the system blocked is not a driver that stopped answering.
      title = i18nT(blockedMessage ? 'pages.settings.computerUseSetup.blocked_title' : 'pages.settings.computerUseSetup.unavailable_title')
      body = blockedMessage ? <ErrorNotice askAgent message={blockedMessage} /> : null
      bodyShowsProblem = Boolean(blockedMessage && problem === blockedMessage)
      // Two actions at most: when the driver was blocked at launch, Restart driver
      // is the one retry and the built-in driver is the way forward.
      actions = (
        <>
          {!builtinBtn && checkAgainBtn}
          <Btn type="button" primary={!builtinBtn} onClick={() => run('restart_driver')} disabled={busy} busy={actionMut.isPending && actionMut.variables === 'restart_driver'}>
            {i18nT('pages.settings.computerUseSetup.restart_action')}
          </Btn>
          {builtinBtn}
        </>
      )
      break
    case 'session0':
      // The heading is the fix, so the server's sentence is not repeated under it;
      // the one line names the cause, the session the gateway runs in.
      title = i18nT('pages.settings.computerUseSetup.session0_title')
      body = (
        <p className="m-0 text-muted" data-testid="cu-setup-desktop">
          {i18nT('pages.settings.computerUseSetup.desktop_line', { kind: i18nT(sessionKindKey('session0')) })}
        </p>
      )
      bodyShowsProblem = true
      actions = checkAgainBtn
      break
    case 'no_desktop': {
      title = i18nT('pages.settings.computerUseSetup.no_desktop_title')
      // The body says what to do in the reader's language and replaces the
      // server's sentence: on a Mac one body per cause (with no cause the notice
      // gives the sentence), on Windows and for the downloaded Linux driver one
      // body. The built-in Linux driver's sentence names the cause (no DISPLAY,
      // the bus turned off), so there the notice is the body.
      const bodyKey =
        doc?.platform === 'macos'
          ? doc.session.cause
            ? MAC_NO_DESKTOP_BODY[doc.session.cause]
            : undefined
          : doc?.platform === 'windows'
            ? 'pages.settings.computerUseSetup.no_desktop_body_windows'
            : doc?.problem && doc.driver.kind === 'native'
              ? undefined
              : 'pages.settings.computerUseSetup.no_desktop_body_linux'
      body = bodyKey ? (
        <p className="m-0" data-testid="cu-no-desktop-body">
          {i18nT(bodyKey)}
        </p>
      ) : null
      bodyShowsProblem = Boolean(bodyKey)
      actions = checkAgainBtn
      break
    }
    case 'unsupported':
      // On a Mac the platform works; only the driver choice is refused, so the
      // heading names that rather than saying Computer Use is unavailable.
      title = i18nT(macosUpstream ? 'pages.settings.computerUseSetup.upstream_not_offered_macos_title' : 'pages.settings.computerUseSetup.unsupported_title')
      // The open-source driver is not offered on macOS: the body says so in the
      // reader's language, and the way forward is the built-in driver, one click away.
      body = macosUpstream ? <p className="m-0">{i18nT('pages.settings.computerUseSetup.upstream_not_offered_macos')}</p> : null
      bodyShowsProblem = macosUpstream
      actions =
        macosUpstream ? (
          <>
            <Btn type="button" onClick={close}>
              {i18nT('pages.settings.computerUseSetup.close')}
            </Btn>
            <Btn type="button" primary onClick={() => run('use_builtin_driver')} disabled={busy} busy={actionMut.isPending && actionMut.variables === 'use_builtin_driver'} data-testid="cu-use-builtin">
              {i18nT('pages.settings.computerUseSetup.use_builtin_action')}
            </Btn>
          </>
        ) : (
          <Btn type="button" onClick={close}>
            {i18nT('pages.settings.computerUseSetup.close')}
          </Btn>
        )
      break
    case 'error':
      title = i18nT('pages.settings.computerUseSetup.error_title')
      // A failed Mac check reads its one step (`checkFailedKey`); the check's own
      // reason stays in the card's Diagnostics.
      body = (
        <ErrorNotice
          askAgent
          message={problem || i18nT('pages.settings.computerUseSetup.error_body')}
          testId={checkFailedTextKey ? 'cu-verify-failed-macos' : undefined}
        />
      )
      bodyShowsProblem = true
      // Reset removes the open-source driver's install; the built-in driver has
      // none, so there it would change nothing.
      actions = (
        <>
          {doc?.driver.kind !== 'native' && (
            <Btn type="button" onClick={() => run('reset')} disabled={busy} data-testid="cu-reset">
              {i18nT('pages.settings.computerUseSetup.reset_action')}
            </Btn>
          )}
          {checkAgainBtn}
        </>
      )
      break
    default:
      break
  }

  // The status read itself failed (network, gateway down): its own view, with
  // the one action that can fix it.
  if (setupQ.isError && !doc) {
    title = i18nT('pages.settings.computerUseSetup.error_title')
    body = <ErrorNotice askAgent message={i18nT('pages.settings.computerUseSetup.status_load_error')} />
    actions = checkAgainBtn
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent maxWidth={560} data-testid="cu-setup-dialog" data-view={setupQ.isError && !doc ? 'load_error' : (view ?? 'loading')}>
        <DialogHeader>
          <DialogTitle>{i18nT('pages.settings.computerUseSetup.dialog_title')}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <div className="space-y-3 text-[13px] text-text">
            {doc && view !== 'intro' && <StepRail doc={doc} />}
            {!doc && !setupQ.isError ? (
              waitingLine(i18nT('pages.settings.computerUseSetup.loading'))
            ) : (
              <section aria-labelledby="cu-setup-view-title" className="space-y-2">
                <h3 id="cu-setup-view-title" ref={headingRef} tabIndex={-1} className="m-0 text-[15px] font-semibold text-text-strong outline-none">
                  {title}
                </h3>
                {body}
                {problem && !bodyShowsProblem && (
                  <div data-testid="cu-setup-problem">
                    <ErrorNotice askAgent message={problem} />
                  </div>
                )}
                {specNotRewritten && <AgentSpecNotRewrittenNotice />}
                {sessionsRestarted && <p className="m-0 text-muted">{i18nT('pages.settings.computerUsePanel.your_chat_sessions_were_restarted')}</p>}
              </section>
            )}
            {/* The dialog holds no draft, so the hand-off cannot lose anything. */}
            <ErrorNotice
              variant="inline"
              askAgent
              message={
                actionError ||
                // A failed refresh keeps the last document on screen: say so rather
                // than show it as live.
                (doc && setupQ.isError ? i18nT('pages.settings.computerUseSetup.status_load_error') : null)
              }
            />
          </div>
        </DialogBody>
        {actions && (
          <DialogFooter>
            <div className="flex flex-wrap justify-end gap-2" data-testid="cu-setup-actions">
              {actions}
            </div>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}
