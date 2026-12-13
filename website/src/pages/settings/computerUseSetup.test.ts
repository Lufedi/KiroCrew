import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ComputerUseSetupDoc } from '../../api/client'
import { grants, setupDoc } from '../../test/computerUseSetupFixtures'
import type { ComputerUseConfigData } from '../../api/client'
import { permissionPollInterval } from './ComputerUsePanel'
import {
  GRANT_POLL_MAX_MS,
  GRANT_POLL_MS,
  PANE_URL,
  SETUP_INSTALL_POLL_MAX_MS,
  SETUP_POLL_MAX_MS,
  SETUP_POLL_MS,
  SETUP_STATES,
  blockedKey,
  canRelaunchApp,
  checkFailedKey,
  grantPollInterval,
  grantStep,
  holderName,
  problemText,
  readinessFor,
  relaunchApp,
  runsDesktopCheck,
  setupPollInterval,
  stepAsk,
  stepsFor,
  viewFor,
  waitExpired,
} from './computerUseSetup'

describe('computerUseSetup', () => {
  const TURN_ON = (name: string) => ({ kind: 'turn_on', name })
  const REOPEN = (name: string) => ({ kind: 'reopen', name })
  it.each([
    ['this_app', 'Kiro Crew', 'Kiro Crew', TURN_ON('Kiro Crew'), REOPEN('Kiro Crew')],
    ['terminal', 'iTerm', 'iTerm', TURN_ON('iTerm'), REOPEN('iTerm')],
    ['other_app', 'Some Editor', 'Some Editor', TURN_ON('Some Editor'), REOPEN('Some Editor')],
    ['program', 'sshd-keygen-wrapper', 'sshd-keygen-wrapper', TURN_ON('sshd-keygen-wrapper'), REOPEN('sshd-keygen-wrapper')],
    // A self answer names no holder: no app can take the grant, so every step's
    // fix is to reopen the app it names, or with none to start Kiro Crew again.
    ['self', 'Kiro Crew', '', REOPEN('Kiro Crew'), REOPEN('Kiro Crew')],
    ['self', '', '', { kind: 'start_again' }, { kind: 'start_again' }],
    ['terminal', '', '', { kind: 'unknown' }, { kind: 'unknown' }],
    ['unknown', 'Terminal', '', { kind: 'unknown' }, { kind: 'unknown' }],
    ['toString', 'Terminal', '', { kind: 'unknown' }, { kind: 'unknown' }],
  ])('reads %s named %j as holder %j, asking %j to turn on and %j to restart', (kind, name, holder, turnOn, restart) => {
    expect(holderName({ kind, name })).toBe(holder)
    expect(stepAsk('accessibility', { kind, name })).toEqual(turnOn)
    expect(stepAsk('screen_recording', { kind, name })).toEqual(turnOn)
    expect(stepAsk('restart', { kind, name })).toEqual(restart)
  })

  it('names no holder for a payload without the responsible block', () => {
    expect(holderName(undefined)).toBe('')
    expect(stepAsk('restart', undefined)).toEqual({ kind: 'unknown' })
  })

  it("gives a problem's own reason, never the backend's next step after it", () => {
    const doc = setupDoc('install_failed', {
      problem: { code: 'install_failed', message: 'the download did not finish', recoverable: true },
      user_action: 'Try the install again.',
    })
    expect(problemText(doc, null)).toBe('the download did not finish')
    expect(problemText(setupDoc('ready', { user_action: 'Run the desktop check.' }), null)).toBeNull()
    // A launch the system blocked reads its localized reason.
    const blocked = setupDoc('temporarily_unavailable', { blocked: 'signal 9', problem: { code: 'launch_blocked', message: 'x', recoverable: true } })
    expect(problemText(blocked, 'The driver was stopped (signal 9).')).toBe('The driver was stopped (signal 9).')
  })

  it("reads a failed check on the built-in macOS driver as one step, and keeps every other check's reason", () => {
    const failed = (platform: ComputerUseSetupDoc['platform'], kind: 'native' | 'upstream') =>
      setupDoc('error', {
        platform,
        driver: { kind },
        problem: { code: 'verify_failed', message: "the accessibility tree of 'Finder' holds no controls", recoverable: true },
      })
    const step = 'Open another app\'s window, turn on Accessibility and Screen Recording in System Settings, then check again.'
    expect(checkFailedKey(failed('macos', 'native'))).toBe('pages.settings.computerUseSetup.verify_failed_macos')
    expect(problemText(failed('macos', 'native'), null, step)).toBe(step)
    // The built-in Linux driver's reason names what to fix, so it stays.
    for (const doc of [failed('linux', 'native'), failed('macos', 'upstream')]) {
      expect(checkFailedKey(doc)).toBeNull()
      expect(problemText(doc, null, step)).toBe("the accessibility tree of 'Finder' holds no controls")
    }
    // Another problem on a Mac keeps its own text.
    const other = setupDoc('error', { platform: 'macos', driver: { kind: 'native' }, problem: { code: 'action_failed', message: 'x', recoverable: true } })
    expect(checkFailedKey(other)).toBeNull()
    expect(problemText(other, null, step)).toBe('x')
  })

  it.each([
    ['windows', 'upstream', 'pages.settings.computerUseSetup.driver_blocked'],
    ['linux', 'upstream', 'pages.settings.computerUseSetup.driver_blocked'],
    ['windows', 'native', 'pages.settings.computerUseSetup.upstream_blocked_native'],
  ] as const)('words a launch blocked on %s with the %s driver', (platform, kind, key) => {
    expect(blockedKey(setupDoc('ready', { platform, blocked: 'signal 9', driver: { kind } }))).toBe(key)
    expect(blockedKey(setupDoc('ready', { platform, driver: { kind } }))).toBeNull()
  })

  it('covers every contract state with a view', () => {
    expect(new Set(SETUP_STATES).size).toBe(SETUP_STATES.length)
    for (const state of SETUP_STATES) expect(viewFor(setupDoc(state))).toBeTruthy()
  })

  it('an installed driver that was never checked asks for the check, not another install', () => {
    const installed = setupDoc('not_configured', {
      platform: 'linux',
      steps: [
        { id: 'install', status: 'done' },
        { id: 'session', status: 'done' },
        { id: 'verify', status: 'current' },
        { id: 'ready', status: 'pending' },
      ],
    })
    expect(viewFor(installed)).toBe('verify')
    const fresh = setupDoc('not_configured', { platform: 'linux', steps: [{ id: 'install', status: 'current' }] })
    expect(viewFor(fresh)).toBe('install')
  })

  it('a headless Linux gateway asks for a desktop session, not a driver restart', () => {
    // The backend reports no desktop session as temporarily_unavailable.
    const headless = setupDoc('temporarily_unavailable', {
      platform: 'linux',
      session: { kind: 'none' },
      problem: { code: 'no_desktop_session', message: 'no DISPLAY or WAYLAND_DISPLAY', recoverable: true },
    })
    expect(viewFor(headless)).toBe('no_desktop')
    expect(viewFor(setupDoc('temporarily_unavailable', { platform: 'windows', session: { kind: 'session0' } }))).toBe('session0')
    // A driver that stopped answering inside a desktop session, and a status read
    // that timed out before any platform was known, stay "not answering".
    expect(viewFor(setupDoc('temporarily_unavailable', { platform: 'linux', session: { kind: 'x11' } }))).toBe('unavailable')
    expect(viewFor(setupDoc('temporarily_unavailable', { platform: 'unknown', session: { kind: 'none' } }))).toBe('unavailable')
    // Unsupported never comes from a missing session: no native Linux driver is not a desktop problem.
    expect(viewFor(setupDoc('unsupported', { platform: 'linux', session: { kind: 'none' }, driver: { kind: 'native' } }))).toBe('unsupported')
  })

  it('runs a desktop check on the open-source driver and the built-in Linux and macOS drivers only', () => {
    expect(runsDesktopCheck(setupDoc('ready', { platform: 'windows' }))).toBe(true)
    expect(runsDesktopCheck(setupDoc('ready', { platform: 'linux' }))).toBe(true)
    expect(runsDesktopCheck(setupDoc('ready', { platform: 'linux', driver: { kind: 'native' } }))).toBe(true)
    expect(runsDesktopCheck(setupDoc('ready', { platform: 'macos', driver: { kind: 'native' } }))).toBe(true)
    expect(runsDesktopCheck(setupDoc('ready', { platform: 'windows', driver: { kind: 'native' } }))).toBe(false)
    expect(runsDesktopCheck(setupDoc('error', { platform: 'linux', driver: { kind: 'none' } }))).toBe(false)
  })

  it('only the ready state maps to the ready view', () => {
    for (const state of SETUP_STATES) {
      expect(viewFor(setupDoc(state)) === 'ready').toBe(state === 'ready')
    }
  })

  it('pins the two pane URLs to the desktop allowlist', () => {
    const allowlist = readFileSync(resolve(__dirname, '../../../electron/external-scheme.js'), 'utf8')
    expect(allowlist).toContain(PANE_URL.accessibility)
    expect(allowlist).toContain(PANE_URL.screen_recording)
  })

  describe('setupPollInterval', () => {
    const t0 = 1_000_000
    it('polls moving states, inside the bound only', () => {
      for (const state of ['installing', 'validating'] as const) {
        expect(setupPollInterval(state, t0, t0)).toBe(SETUP_POLL_MS)
      }
      expect(setupPollInterval('validating', t0, t0 + SETUP_POLL_MAX_MS)).toBe(false)
      expect(setupPollInterval('installing', t0, t0 + SETUP_POLL_MAX_MS)).toBe(SETUP_POLL_MS)
      expect(setupPollInterval('installing', t0, t0 + SETUP_INSTALL_POLL_MAX_MS)).toBe(false)
    })
    it('never polls a resting state', () => {
      for (const state of ['disabled', 'not_configured', 'ready', 'error', 'unsupported', 'temporarily_unavailable', 'install_failed'] as const) {
        expect(setupPollInterval(state, t0, t0)).toBe(false)
      }
      expect(setupPollInterval(undefined, t0, t0)).toBe(false)
    })
    it('waitExpired agrees with the poll bound', () => {
      expect(waitExpired('validating', t0, t0 + SETUP_POLL_MAX_MS - 1)).toBe(false)
      expect(waitExpired('validating', t0, t0 + SETUP_POLL_MAX_MS)).toBe(true)
      expect(waitExpired('ready', t0, t0 + 10 * SETUP_POLL_MAX_MS)).toBe(false)
    })
  })

  it('falls back to the driver walk when the document carries no steps', () => {
    expect(stepsFor(setupDoc('error', { platform: 'linux' })).map(s => s.id)).toEqual(['install', 'session', 'verify', 'ready'])
    expect(stepsFor(setupDoc('error')).map(s => s.id)).toEqual(['install', 'session', 'verify', 'ready'])
    // macOS has the built-in driver only, which has no install step: its walk is
    // its desktop check, then Ready.
    expect(stepsFor(setupDoc('error', { platform: 'macos', driver: { kind: 'native' } })).map(s => s.id)).toEqual(['verify', 'ready'])
  })

  it.each<[ComputerUseSetupDoc['platform'], string[]]>([
    ['linux', ['verify', 'ready']],
    ['windows', ['ready']],
    ['macos', ['verify', 'ready']],
  ])('an early error on %s, which names no driver, walks the built-in driver', (platform, walk) => {
    const doc = setupDoc('error', { platform, driver: { kind: 'none', installed: false, healthy: false } })
    expect(stepsFor(doc).map(s => s.id)).toEqual(walk)
  })

  // Only the open-source driver is blocked, and it runs only on Linux and Windows,
  // which both have the built-in driver to step back to.
  it.each<ComputerUseSetupDoc['platform']>(['linux', 'windows'])('a blocked open-source driver on %s names the built-in driver', platform => {
    const doc = setupDoc('temporarily_unavailable', { platform, blocked: 'signal 9' })
    expect(blockedKey(doc)).toBe('pages.settings.computerUseSetup.driver_blocked')
    expect(blockedKey({ ...doc, driver: { ...doc.driver, kind: 'native' } })).toBe('pages.settings.computerUseSetup.upstream_blocked_native')
    expect(blockedKey({ ...doc, blocked: '' })).toBeNull()
  })

  it.each([
    ['plain ready', setupDoc('ready'), grants(), 'ready'],
    ['ready with a problem', setupDoc('ready', { problem: { code: 'action_failed', message: 'x', recoverable: true } }), grants(), 'attention'],
    // A passed check wins over the probe's reading, which is advisory.
    [
      'built-in macOS checked, a permission reads missing',
      setupDoc('ready', { platform: 'macos', driver: { kind: 'native' } }),
      grants({ accessibility: 'missing' }),
      'ready',
    ],
    [
      'built-in macOS checked, screen recording reads missing',
      setupDoc('ready', { platform: 'macos', driver: { kind: 'native' } }),
      grants({ screen_recording: 'missing' }),
      'ready',
    ],
    [
      'built-in macOS at the check, a permission missing',
      setupDoc('not_configured', { platform: 'macos', driver: { kind: 'native' }, steps: [{ id: 'verify', status: 'current' }] }),
      grants({ accessibility: 'missing' }),
      'needs_permission',
    ],
    [
      'built-in macOS, both unknown',
      setupDoc('ready', { platform: 'macos', driver: { kind: 'native' } }),
      grants({ accessibility: 'unknown', screen_recording: 'unknown' }),
      'ready',
    ],
    // The badge has no separate "built-in" ready: the reason text says why.
    ['open-source blocked, built-in in use', setupDoc('ready', { blocked: 'access denied', driver: { kind: 'native' } }), grants(), 'ready'],
    // The grant rows belong to the built-in macOS driver only.
    ['Windows, a grant reads missing', setupDoc('ready', { driver: { kind: 'native' } }), grants({ accessibility: 'missing' }), 'ready'],
    ['disabled', setupDoc('disabled'), grants(), 'off'],
    ['not configured', setupDoc('not_configured'), grants(), 'needs_setup'],
    ['error', setupDoc('error', { problem: { code: 'verify_failed', message: 'x', recoverable: true } }), grants(), 'attention'],
  ] as const)('derives the badge for %s', (_name, doc, permissions, want) => {
    expect(readinessFor(doc, permissions)).toBe(want)
  })

  it('summarizes readiness for the status card', () => {
    expect(readinessFor(setupDoc('disabled'), grants())).toBe('off')
    expect(readinessFor(setupDoc('ready'), grants())).toBe('ready')
    expect(readinessFor(setupDoc('unsupported'), grants())).toBe('unavailable')
    // The open-source driver chosen on a Mac: the Mac works, the choice needs changing.
    expect(readinessFor(setupDoc('unsupported', { platform: 'macos', driver: { kind: 'upstream' } }), grants())).toBe('attention')
    expect(readinessFor(setupDoc('unsupported', { platform: 'macos', driver: { kind: 'native' } }), grants())).toBe('unavailable')
    expect(readinessFor(setupDoc('temporarily_unavailable'), grants())).toBe('attention')
    expect(readinessFor(setupDoc('install_failed'), grants())).toBe('attention')
    expect(readinessFor(setupDoc('installing'), grants())).toBe('needs_setup')
  })

  describe('the macOS permission steps', () => {
    const MAC = { platform: 'macos' as const, session: { kind: 'aqua' as const }, driver: { kind: 'native' as const, version: '' } }
    const atCheck = setupDoc('not_configured', { ...MAC, steps: [{ id: 'verify', status: 'current' }, { id: 'ready', status: 'pending' }] })
    const failedCheck = setupDoc('error', {
      ...MAC,
      steps: [{ id: 'verify', status: 'failed' }, { id: 'ready', status: 'pending' }],
      problem: { code: 'verify_failed', message: 'no window', recoverable: true },
    })
    const ready = setupDoc('ready', MAC)

    it('asks for Accessibility first, then Screen Recording, at the check or after a failed one', () => {
      for (const doc of [atCheck, failedCheck]) {
        expect(grantStep(doc, grants({ accessibility: 'missing', screen_recording: 'missing' }))).toBe('accessibility')
        expect(grantStep(doc, grants({ screen_recording: 'missing' }))).toBe('screen_recording')
        expect(grantStep(doc, grants())).toBe(null)
        // A reading the probe could not make is not a missing grant.
        expect(grantStep(doc, grants({ accessibility: 'unknown', screen_recording: 'unknown' }))).toBe(null)
      }
      expect(grantStep(atCheck, undefined)).toBe(null)
    })

    it('lets a passed check win over a grant the probe reads missing', () => {
      for (const reading of [grants({ accessibility: 'missing' }), grants({ screen_recording: 'missing' }), grants({ accessibility: 'missing', screen_recording: 'missing' })]) {
        expect(grantStep(ready, reading)).toBe(null)
        expect(viewFor(ready, reading)).toBe('ready')
        expect(readinessFor(ready, reading)).toBe('ready')
      }
    })

    it('shows the restart step only at the check, after the dialog saw Screen Recording turn on', () => {
      expect(grantStep(atCheck, grants(), true)).toBe('restart')
      expect(grantStep(failedCheck, grants(), true)).toBe('restart')
      expect(grantStep(atCheck, grants(), false)).toBe(null)
      // After a passed check, the process that captures already holds the grant.
      expect(grantStep(ready, grants(), true)).toBe(null)
      // A missing grant still comes first.
      expect(grantStep(atCheck, grants({ accessibility: 'missing' }), true)).toBe('accessibility')
      // Screen Recording that went back to unknown is not a grant to restart for.
      expect(grantStep(atCheck, grants({ screen_recording: 'unknown' }), true)).toBe(null)
    })

    it('leaves every other document to its own view', () => {
      const missing = grants({ accessibility: 'missing', screen_recording: 'missing' })
      const others = [
        // A check that is running keeps its spinner.
        setupDoc('validating', { ...MAC, steps: [{ id: 'verify', status: 'current' }] }),
        setupDoc('disabled', MAC),
        setupDoc('temporarily_unavailable', { ...MAC, session: { kind: 'none' } }),
        setupDoc('error', { ...MAC, problem: { code: 'status_unreadable', message: 'x', recoverable: true } }),
        setupDoc('ready', { ...MAC, problem: { code: 'action_failed', message: 'x', recoverable: true } }),
        // The grant rows belong to the built-in macOS driver only.
        setupDoc('ready', { driver: { kind: 'native' } }),
        setupDoc('ready', { platform: 'linux', driver: { kind: 'native' } }),
        setupDoc('unsupported', { platform: 'macos', driver: { kind: 'upstream' } }),
        setupDoc('ready', { platform: 'macos', driver: { kind: 'upstream' } }),
        // Not configured anywhere but at the check (the view asks for an install there).
        setupDoc('not_configured', { ...MAC, steps: [{ id: 'verify', status: 'pending' }, { id: 'ready', status: 'pending' }] }),
      ]
      for (const doc of others) expect(grantStep(doc, missing, true)).toBe(null)
    })

    it('derives the badge and the dialog view from the same step, so they agree', () => {
      const readings = [
        grants(),
        grants({ accessibility: 'missing' }),
        grants({ screen_recording: 'missing' }),
        grants({ accessibility: 'missing', screen_recording: 'missing' }),
        grants({ accessibility: 'unknown', screen_recording: 'unsupported' }),
      ]
      const docs = [atCheck, failedCheck, ready, ...SETUP_STATES.map(state => setupDoc(state, MAC)), ...SETUP_STATES.map(state => setupDoc(state))]
      for (const doc of docs) {
        for (const permissions of readings) {
          const asks = readinessFor(doc, permissions) === 'needs_permission'
          expect(viewFor(doc, permissions) === 'permission').toBe(asks)
          expect(asks).toBe(grantStep(doc, permissions) !== null)
        }
      }
      expect(readinessFor(atCheck, grants({ accessibility: 'missing' }))).toBe('needs_permission')
      expect(viewFor(atCheck, grants())).toBe('verify')
      expect(viewFor(atCheck, grants(), true)).toBe('permission')
      // The restart step is the dialog's: the badge still says setup is not done.
      expect(readinessFor(atCheck, grants())).toBe('needs_setup')
    })

    it('polls the grants at the card poll cadence, inside the same bound, while a grant is missing', () => {
      const t0 = 1_000_000
      const cfg = { platform: 'macos', supported: true, permissions: grants({ accessibility: 'missing' }) } as Pick<
        ComputerUseConfigData,
        'platform' | 'supported' | 'permissions'
      >
      // One cadence, so the dialog's read and the card's land together and spawn one probe.
      expect(grantPollInterval('accessibility', t0, t0)).toBe(GRANT_POLL_MS)
      expect(GRANT_POLL_MS).toBe(permissionPollInterval(cfg, t0, t0))
      expect(permissionPollInterval(cfg, t0, t0 + GRANT_POLL_MAX_MS - 1)).toBe(GRANT_POLL_MS)
      expect(permissionPollInterval(cfg, t0, t0 + GRANT_POLL_MAX_MS)).toBe(false)
      expect(grantPollInterval('screen_recording', t0, t0 + GRANT_POLL_MAX_MS - 1)).toBe(GRANT_POLL_MS)
      expect(grantPollInterval('screen_recording', t0, t0 + GRANT_POLL_MAX_MS)).toBe(false)
      // Nothing to wait for: no step, or the restart, which only the person can do.
      expect(grantPollInterval(null, t0, t0)).toBe(false)
      expect(grantPollInterval('restart', t0, t0)).toBe(false)
    })
  })

  describe('the desktop app quitting and reopening itself', () => {
    type Win = {
      updateAPI?: { relaunch?: () => Promise<unknown>; canRelaunch?: () => Promise<unknown> }
      gatewayRestartAPI?: { available?: () => Promise<unknown>; restart?: () => Promise<unknown> }
    }
    const win = window as unknown as Win
    afterEach(() => {
      delete win.updateAPI
      delete win.gatewayRestartAPI
    })

    it('can relaunch only where both calls exist and the app accepts this window', async () => {
      const relaunch = async () => ({ ok: true })
      win.gatewayRestartAPI = { available: async () => true }
      expect(await canRelaunchApp()).toBe(false)
      win.updateAPI = { relaunch }
      expect(await canRelaunchApp()).toBe(false)
      win.updateAPI = { canRelaunch: async () => true }
      expect(await canRelaunchApp()).toBe(false)
      for (const answer of [false, 'true', 1, undefined]) {
        win.updateAPI = { relaunch, canRelaunch: async () => answer }
        expect(await canRelaunchApp()).toBe(false)
      }
      win.updateAPI = {
        relaunch,
        canRelaunch: async () => {
          throw new Error('refused')
        },
      }
      expect(await canRelaunchApp()).toBe(false)
      win.updateAPI = { relaunch, canRelaunch: async () => true }
      expect(await canRelaunchApp()).toBe(true)
    })

    it('can relaunch only where this app started the gateway the window shows', async () => {
      win.updateAPI = { relaunch: async () => ({ ok: true }), canRelaunch: async () => true }
      // A browser tab, or a shell without the Restart gateway check.
      expect(await canRelaunchApp()).toBe(false)
      win.gatewayRestartAPI = {}
      expect(await canRelaunchApp()).toBe(false)
      // An adopted gateway, or any answer but `true`.
      for (const answer of [false, 'true', 1, undefined]) {
        win.gatewayRestartAPI = { available: async () => answer }
        expect(await canRelaunchApp()).toBe(false)
      }
      win.gatewayRestartAPI = {
        available: async () => {
          throw new Error('refused')
        },
      }
      expect(await canRelaunchApp()).toBe(false)
      win.gatewayRestartAPI = { available: async () => true }
      expect(await canRelaunchApp()).toBe(true)
    })

    it('reads a relaunch as accepted unless the app refuses it or cannot be asked', async () => {
      expect(await relaunchApp()).toBe(false)
      win.updateAPI = { relaunch: async () => ({ ok: false, error: 'refused' }) }
      expect(await relaunchApp()).toBe(false)
      win.updateAPI = {
        relaunch: async () => {
          throw new Error('gone')
        },
      }
      expect(await relaunchApp()).toBe(false)
      win.updateAPI = { relaunch: async () => ({ ok: true }) }
      expect(await relaunchApp()).toBe(true)
    })
  })
})
