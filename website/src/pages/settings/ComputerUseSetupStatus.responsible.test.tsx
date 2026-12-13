import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen } from '@testing-library/react'
import { renderWithProviders } from '../../test/helpers'
import { grants, setupDoc } from '../../test/computerUseSetupFixtures'
import type { ComputerUseResponsibleApp } from '../../api/client/browserAndComputerUse'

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

const getSetup = api.getComputerUseSetup as ReturnType<typeof vi.fn>
const UNKNOWN = 'Turn on for the app that started Kiro Crew.'

async function holderLine(
  responsible: ComputerUseResponsibleApp,
  driver: 'native' | 'upstream' = 'native',
  accessibility: 'granted' | 'missing' = 'missing',
) {
  getSetup.mockResolvedValue(
    setupDoc('ready', { platform: 'macos', session: { kind: 'aqua' }, driver: { kind: driver, version: '' } }),
  )
  renderWithProviders(<ComputerUseSetupStatus part="details" onOpenSetup={vi.fn()} permissions={grants({ accessibility, responsible })} />)
  await screen.findByTestId('cu-status-accessibility')
  return screen.queryByTestId('cu-status-responsible')
}

describe('ComputerUseSetupStatus names the app macOS holds responsible for the grants', () => {
  beforeEach(() => vi.clearAllMocks())

  it.each([
    ['this_app', 'Kiro Crew', 'Turn on for Kiro Crew.'],
    ['terminal', 'iTerm', 'Turn on for iTerm, which started Kiro Crew.'],
    ['other_app', 'Some Editor', 'Turn on for Some Editor, which started Kiro Crew.'],
    ['program', 'sshd-keygen-wrapper', 'Turn on for sshd-keygen-wrapper, which started Kiro Crew.'],
  ])('renders the %s line with its name', async (kind, name, text) => {
    const line = await holderLine({ kind, name })
    // One line names every holder, and why it holds them where that is not the
    // desktop app itself; the glyph shows its kind.
    expect(line?.textContent).toBe(text)
    expect(line).toHaveAttribute('data-kind', kind)
  })

  it('shows no line while no grant reads missing', async () => {
    // The line says what to turn on, so with nothing to turn on it has nothing to say.
    expect(await holderLine({ kind: 'terminal', name: 'Terminal' }, 'native', 'granted')).not.toBeInTheDocument()
    expect(screen.queryByTestId('cu-status-grant-actions')).not.toBeInTheDocument()
  })

  // The dialog's heading for the same answer, word for word.
  it('gives the reopen remedy for a self answer that names the parent app', async () => {
    const line = await holderLine({ kind: 'self', name: 'Kiro Crew' })
    expect(line?.textContent).toBe('Quit and reopen Kiro Crew')
    expect(line).toHaveAttribute('data-kind', 'self')
  })

  it('gives the start-elsewhere remedy for a self answer with no name', async () => {
    const line = await holderLine({ kind: 'self', name: '' })
    expect(line?.textContent).toBe('Start Kiro Crew from the desktop app or a terminal you keep open')
    expect(line).toHaveAttribute('data-kind', 'self')
  })

  it.each([
    ['unknown', ''],
    ['terminal', ''],
    ['admin', 'Terminal'],
    ['toString', 'Terminal'],
  ])('reads %s with name %j as unknown', async (kind, name) => {
    const line = await holderLine({ kind, name })
    expect(line).toHaveTextContent(UNKNOWN)
    expect(line).toHaveAttribute('data-kind', 'unknown')
  })

  it('reads a payload without the responsible block as unknown', async () => {
    const line = await holderLine(undefined as unknown as ComputerUseResponsibleApp)
    expect(line).toHaveTextContent(UNKNOWN)
  })

  it('shows no holder line outside the native driver', async () => {
    expect(await holderLine({ kind: 'terminal', name: 'Terminal' }, 'upstream')).not.toBeInTheDocument()
  })
})
