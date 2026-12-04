import { useEffect, useState, type ReactNode } from 'react'
import { isWeb } from '../platform'
import { useLauncher } from '../store'
import { CacheCard } from './CacheCard'
import { SteamLink } from './SteamLink'

type Step = 'link' | 'cache' | 'done'

function StepHeader({ number, title, active, done }: { number: number; title: string; active: boolean; done: boolean }) {
  return (
    <div className={`flex items-center gap-3 ${active ? 'text-ink' : 'text-muted'}`}>
      <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${done ? 'bg-[#35c46a] text-black' : active ? 'bg-accent text-white' : 'bg-raised'}`}>
        {done ? '✓' : number}
      </span>
      <span className="font-display text-lg font-semibold">{title}</span>
    </div>
  )
}

function Section({ children, show }: { children: ReactNode; show: boolean }) {
  if (!show) return null
  return <div className="ml-0 sm:ml-11 motion-safe:animate-[fade-in_250ms_ease-out]">{children}</div>
}

/**
 * The first time: link the Steam account on the server, send this PC's Steam downloads through the
 * cache, and check it works. Each step can be redone from here later.
 */
export function SteamGuide() {
  const { steamGuideOpen, steamStatus, loadSteam } = useLauncher()
  const [step, setStep] = useState<Step>('link')
  const web = isWeb()

  useEffect(() => {
    if (steamGuideOpen) setStep(steamStatus?.logged_in ? 'cache' : 'link')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steamGuideOpen])

  useEffect(() => {
    if (!steamGuideOpen) return
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && useLauncher.setState({ steamGuideOpen: false })
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [steamGuideOpen])

  if (!steamGuideOpen) return null
  const close = () => {
    useLauncher.setState({ steamGuideOpen: false })
    void loadSteam()
  }
  const linked = step !== 'link'

  return (
    <div data-gamepad-scope="45" className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm sm:p-6" onClick={close}>
      <div role="dialog" aria-modal="true" aria-label="Set up Steam" onClick={(event) => event.stopPropagation()} className="relative max-h-[90vh] w-full max-w-[640px] overflow-y-auto rounded-xl bg-surface px-5 py-6 sm:px-8 sm:py-8 shadow-[0_30px_120px_rgba(0,0,0,0.6)]">
        <button type="button" onClick={close} data-gamepad-back aria-label="Close" className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full bg-black/40 text-lg hover:bg-black/70">
          ✕
        </button>
        <h2 className="font-display text-2xl font-semibold">Set up the Steam cache</h2>
        <p className="mt-2 text-sm text-muted">
          The server downloads your Steam games once and keeps them up to date. Every PC then installs and updates them from the server, at the speed of your network.
        </p>

        <div className="mt-7 flex flex-col gap-5">
          <StepHeader number={1} title="Link your Steam account" active={step === 'link'} done={linked} />
          <Section show={step === 'link'}>
            <SteamLink onLinked={() => setStep('cache')} />
          </Section>

          <StepHeader number={2} title={web ? 'Turn the cache on in each PC' : 'Use the cache on this PC'} active={step === 'cache'} done={step === 'done'} />
          <Section show={step === 'cache'}>
            <div className="flex flex-col gap-4">
              <p className="text-sm text-muted">
                Steam on this PC has to download from the server instead of the internet. Orus adds one line to Windows’ hosts file for that, then checks the cache answers.
              </p>
              <CacheCard onReady={() => setStep('done')} />
              <button type="button" onClick={() => setStep('done')} className="self-start text-sm text-muted underline-offset-4 hover:text-ink hover:underline">
                {web ? 'Got it' : 'Skip for now'}
              </button>
            </div>
          </Section>

          <StepHeader number={3} title="Ready" active={step === 'done'} done={false} />
          <Section show={step === 'done'}>
            <div className="flex flex-col gap-3 text-sm">
              <p>Pick games to keep on the server from the Steam tab. When you install or update one on a PC, Steam takes it from the cache.</p>
              <p className="text-muted">Orus never updates games on the PC itself. “Up to date” means the server has the latest version, so Steam’s own update is fast.</p>
              <button type="button" onClick={close} className="mt-2 self-start rounded-md bg-accent px-6 py-2.5 font-semibold text-white hover:bg-accent-bright hover:text-black">
                Done
              </button>
            </div>
          </Section>
        </div>
      </div>
    </div>
  )
}
