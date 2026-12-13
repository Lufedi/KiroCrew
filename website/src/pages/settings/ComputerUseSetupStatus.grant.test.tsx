import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithProviders } from '../../test/helpers'
import { grants, setupDoc } from '../../test/computerUseSetupFixtures'
import type { ComputerUsePermissions } from '../../api/client'

vi.mock('../../api/client', () => ({
  api: {
    getComputerUseConfig: vi.fn(),
    saveComputerUseConfig: vi.fn(),
    getComputerUseSetup: vi.fn(),
    runComputerUseSetupAction: vi.fn(),
  },
}))

import { api } from '../../api/client'
import { ComputerUseSetupStatus } from './ComputerUseSetupStatus'
import { GRANT_ANSWERS, canRequestGrant, grantAnswerFailed, requestGrant } from './computerUseSetup'

const getSetup = api.getComputerUseSetup as ReturnType<typeof vi.fn>
type Win = { computerUseGrantAPI?: { ask: (grant: string) => Promise<unknown> } }
const win = window as unknown as Win

// Each test sets the document it reads; none may reach the next.
beforeEach(() => getSetup.mockReset())

function withBridge(ask: (grant: string) => Promise<unknown>) {
  const spy = vi.fn(ask)
  win.computerUseGrantAPI = { ask: spy }
  return spy
}

async function renderCard(
  permissions: ComputerUsePermissions = grants({ accessibility: 'missing' }),
  { driver = 'native', onOpenSystemSettings = vi.fn() }: { driver?: 'native' | 'upstream'; onOpenSystemSettings?: () => void } = {},
) {
  getSetup.mockResolvedValue(
    setupDoc('ready', { platform: 'macos', session: { kind: 'aqua' }, driver: { kind: driver, version: '' } }),
  )
  renderWithProviders(
    <ComputerUseSetupStatus part="details" onOpenSetup={vi.fn()} onOpenSystemSettings={onOpenSystemSettings} permissions={permissions} />,
  )
  await screen.findByTestId('cu-status-accessibility')
}

/** The labels of the card's grant buttons, in order. */
const grantLabels = () => within(screen.getByTestId('cu-status-grant-actions')).getAllByRole('button').map(b => b.textContent)

describe('requestGrant reads only the closed answer set', () => {
  afterEach(() => {
    delete win.computerUseGrantAPI
  })

  it('matches the answers the desktop app gives, one for one', () => {
    const source = readFileSync(resolve(__dirname, '../../../electron/computer-use-grant.js'), 'utf8')
    const block = source.slice(source.indexOf('const GRANT_ANSWERS = Object.freeze(['), source.indexOf(']);'))
    const desktop = [...block.matchAll(/"([a-z_]+)"/g)].map(m => m[1])
    expect([...desktop].sort()).toEqual([...GRANT_ANSWERS].sort())
  })

  it('passes each answer in the set through and asks for Accessibility only', async () => {
    for (const answer of GRANT_ANSWERS) {
      const ask = withBridge(async () => answer)
      expect(await requestGrant('accessibility')).toBe(answer)
      expect(ask).toHaveBeenCalledWith('accessibility')
    }
  })

  it.each([['granted'], [''], [null], [42], [{ code: 'asked' }]])('reads %j as unsupported', async answer => {
    withBridge(async () => answer)
    expect(await requestGrant('accessibility')).toBe('unsupported')
  })

  it('reads a refused call, and a window with no bridge, as unsupported', async () => {
    withBridge(async () => {
      throw new Error('computer-use:ask-grant is restricted to the local dashboard')
    })
    expect(await requestGrant('accessibility')).toBe('unsupported')
    delete win.computerUseGrantAPI
    expect(canRequestGrant()).toBe(false)
    expect(await requestGrant('accessibility')).toBe('unsupported')
  })
})

describe('ComputerUseSetupStatus asks macOS for Accessibility only from its button', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => {
    delete win.computerUseGrantAPI
  })

  it('offers the ask beside the pane button in the desktop app, and asks nothing on render', async () => {
    const ask = withBridge(async () => 'asked')
    await renderCard()
    expect(screen.getByTestId('cu-status-ask-accessibility')).toHaveTextContent('Ask macOS for Accessibility')
    expect(screen.getByTestId('cu-status-open-accessibility')).toBeInTheDocument()
    expect(grantLabels()).toEqual(['Ask macOS for Accessibility', 'Open System Settings'])
    expect(ask).not.toHaveBeenCalled()
  })

  it('offers only the first missing grant its buttons, two at most', async () => {
    withBridge(async () => 'asked')
    await renderCard(grants({ accessibility: 'missing', screen_recording: 'missing' }))
    expect(grantLabels()).toEqual(['Ask macOS for Accessibility', 'Open System Settings'])
    expect(screen.getByTestId('cu-status-open-accessibility')).toBeInTheDocument()
    expect(screen.queryByTestId('cu-status-open-screen_recording')).not.toBeInTheDocument()
  })

  it('offers the first missing grant its pane alone in a plain browser', async () => {
    await renderCard(grants({ accessibility: 'missing', screen_recording: 'missing' }))
    expect(grantLabels()).toEqual(['Open System Settings'])
    expect(screen.queryByTestId('cu-status-open-screen_recording')).not.toBeInTheDocument()
  })

  it('has no ask in a plain browser, only the pane button', async () => {
    await renderCard()
    expect(screen.queryByTestId('cu-status-ask-accessibility')).not.toBeInTheDocument()
    expect(screen.getByTestId('cu-status-open-accessibility')).toBeInTheDocument()
  })

  it('has no ask while Accessibility reads allowed, even if Screen Recording is missing', async () => {
    withBridge(async () => 'asked')
    await renderCard(grants({ screen_recording: 'missing' }))
    expect(screen.queryByTestId('cu-status-ask-accessibility')).not.toBeInTheDocument()
    expect(screen.getByTestId('cu-status-open-screen_recording')).toBeInTheDocument()
    expect(grantLabels()).toEqual(['Open System Settings'])
  })

  it('has no ask on the open-source driver', async () => {
    withBridge(async () => 'asked')
    await renderCard(grants({ accessibility: 'missing' }), { driver: 'upstream' })
    expect(screen.queryByTestId('cu-status-ask-accessibility')).not.toBeInTheDocument()
  })

  it.each([
    ['asked', 'macOS is asking now.', true, false],
    ['already_granted', 'Already allowed.', true, false],
    ['already_asked', 'Already asked. Turn it on in System Settings.', false, false],
    ['not_owner', 'The desktop app did not start Kiro Crew. Use System Settings.', false, false],
    // The card's own button label, so the person knows which button to click.
    ['no_click', 'Click Ask macOS for Accessibility again.', false, true],
    ['unsupported', 'The desktop app cannot ask macOS. Use System Settings.', false, false],
  ])('a click that answers %s says so', async (answer, text, restartsPoll, asksAgain) => {
    const ask = withBridge(async () => answer)
    const onOpenSystemSettings = vi.fn()
    await renderCard(grants({ accessibility: 'missing' }), { onOpenSystemSettings })
    fireEvent.click(screen.getByTestId('cu-status-ask-accessibility'))
    const line = await screen.findByTestId('cu-status-grant-answer')
    expect(line).toHaveTextContent(text)
    expect(line).toHaveAttribute('data-answer', answer)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledWith('accessibility')
    expect(onOpenSystemSettings).toHaveBeenCalledTimes(restartsPoll ? 1 : 0)
    // The pane button stays in every answer: macOS asks once, and a Deny leaves only the pane.
    // The ask stays only where the app saw no click, since no other answer lets a click ask.
    expect(grantLabels()).toEqual(asksAgain ? ['Ask macOS for Accessibility', 'Open System Settings'] : ['Open System Settings'])
  })

  it('counts a refused click and an ask the app could not make as failures, and nothing else', () => {
    expect(GRANT_ANSWERS.filter(grantAnswerFailed)).toEqual(['not_owner', 'no_click', 'unsupported'])
  })

  it.each([
    ['asked', 'macOS is asking now.', false],
    ['already_granted', 'Already allowed.', false],
    ['already_asked', 'Already asked. Turn it on in System Settings.', false],
    ['not_owner', 'The desktop app did not start Kiro Crew. Use System Settings.', true],
    ['no_click', 'Click Ask macOS for Accessibility again.', true],
    ['unsupported', 'The desktop app cannot ask macOS. Use System Settings.', true],
  ])('shows the answer %s through ErrorNotice only when the ask failed', async (answer, text, failed) => {
    withBridge(async () => answer)
    await renderCard()
    fireEvent.click(screen.getByTestId('cu-status-ask-accessibility'))
    const line = await screen.findByTestId('cu-status-grant-answer')
    if (failed) {
      expect(line).not.toHaveAttribute('role')
      expect(within(line).getByRole('alert')).toHaveTextContent(text)
      // More holds the limit drafts, so the card's notice gives no hand-off there.
      expect(within(line).queryByRole('button', { name: /ask the agent/i })).not.toBeInTheDocument()
    } else {
      expect(line).toHaveAttribute('role', 'status')
      expect(line).toHaveTextContent(text)
      expect(within(line).queryByRole('alert')).not.toBeInTheDocument()
    }
  })

  it('holds the button while the app answers', async () => {
    let finish: (value: string) => void = () => {}
    withBridge(() => new Promise(resolveAnswer => { finish = resolveAnswer }))
    await renderCard()
    const button = screen.getByTestId('cu-status-ask-accessibility')
    fireEvent.click(button)
    await waitFor(() => expect(button).toBeDisabled())
    finish('no_click')
    await waitFor(() => expect(button).not.toBeDisabled())
  })
})

describe('the card while a grant reads missing', () => {
  const MAC = { platform: 'macos' as const, session: { kind: 'aqua' as const }, driver: { kind: 'native' as const, version: '' } }
  const AT_CHECK = setupDoc('not_configured', { ...MAC, steps: [{ id: 'verify', status: 'current' }, { id: 'ready', status: 'pending' }] })

  it('reads Needs permission at the check and offers Continue setup as its one primary', async () => {
    getSetup.mockResolvedValue(AT_CHECK)
    const onOpenSetup = vi.fn()
    renderWithProviders(<ComputerUseSetupStatus part="summary" onOpenSetup={onOpenSetup} permissions={grants({ screen_recording: 'missing' })} />)
    const primary = await screen.findByTestId('cu-open-setup')
    expect(primary).toHaveTextContent('Continue setup')
    expect(primary).toHaveClass('busy-cue-primary')
    expect(screen.getByText('Needs permission')).toBeInTheDocument()
    fireEvent.click(primary)
    expect(onOpenSetup).toHaveBeenCalledTimes(1)
  })

  it('offers no primary while policy locks the page', async () => {
    getSetup.mockResolvedValue(AT_CHECK)
    renderWithProviders(<ComputerUseSetupStatus part="summary" onOpenSetup={vi.fn()} locked permissions={grants({ accessibility: 'missing' })} />)
    await screen.findByText('Needs permission')
    expect(screen.queryByTestId('cu-open-setup')).not.toBeInTheDocument()
  })

  it('reads Ready after a passed check, keeps Run check, and keeps the grant help', async () => {
    // The probe reads Accessibility missing, though the check passed for this install.
    getSetup.mockResolvedValue(setupDoc('ready', MAC))
    renderWithProviders(<ComputerUseSetupStatus part="all" onOpenSetup={vi.fn()} permissions={grants({ accessibility: 'missing' })} />)
    expect(await screen.findByText('Ready')).toBeInTheDocument()
    expect(screen.queryByText('Needs permission')).not.toBeInTheDocument()
    expect(screen.queryByTestId('cu-open-setup')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /run check/i }))
    await waitFor(() => expect(api.runComputerUseSetupAction).toHaveBeenCalledWith('verify'))
    expect(screen.getByTestId('cu-status-open-accessibility')).toBeInTheDocument()
  })

  it.each([
    ['accessibility', grants({ accessibility: 'missing', screen_recording: 'missing' }), 'cu-status-accessibility', 'cu-status-screen-recording'],
    ['screen_recording', grants({ screen_recording: 'missing' }), 'cu-status-screen-recording', null],
  ] as const)('puts the line and buttons for %s under its own row', async (pane, permissions, own, next) => {
    getSetup.mockResolvedValue(AT_CHECK)
    renderWithProviders(<ComputerUseSetupStatus part="details" onOpenSetup={vi.fn()} permissions={permissions} />)
    const help = await screen.findByTestId('cu-status-grant-help')
    expect(help).toHaveAttribute('data-pane', pane)
    expect(within(help).getByTestId(`cu-status-open-${pane}`)).toBeInTheDocument()
    expect(within(help).getByTestId('cu-status-responsible')).toBeInTheDocument()
    // Right after its own row, and before the next one.
    expect(screen.getByTestId(own).nextElementSibling).toBe(help)
    if (next) expect(help.nextElementSibling).toBe(screen.getByTestId(next))
  })

  it("keeps a failed Mac check's own reason in Diagnostics, under a notice that says the step", async () => {
    getSetup.mockResolvedValue(
      setupDoc('error', {
        ...MAC,
        problem: { code: 'verify_failed', message: "the accessibility tree of 'Finder' holds no controls", recoverable: true },
        steps: [{ id: 'verify', status: 'failed' }, { id: 'ready', status: 'pending' }],
      }),
    )
    renderWithProviders(<ComputerUseSetupStatus part="all" onOpenSetup={vi.fn()} permissions={grants({ accessibility: 'missing' })} />)
    const notice = await screen.findByTestId('cu-status-problem')
    expect(notice).toHaveTextContent('Open another app\'s window, turn on Accessibility and Screen Recording in System Settings, then check again.')
    expect(notice).not.toHaveTextContent(/holds no controls/)
    expect(screen.getByTestId('cu-status-diag-problem')).toHaveTextContent("verify_failed: the accessibility tree of 'Finder' holds no controls")
  })
})
