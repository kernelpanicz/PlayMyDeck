import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useDeck } from '../lib/deck';
import { loadInputSettings, saveInputSettings } from '../lib/settings';
import { useRemoteInput } from '../components/controller/useRemoteInput';
import { DeckController } from '../components/controller/DeckController';
import { PlayerCard } from '../components/PlayerCard';
import { DeckBar } from '../components/DeckBar';
import { QueuePanel } from '../components/QueuePanel';
import { ChatPanel } from '../components/ChatPanel';
import { SessionBanner } from '../components/SessionBanner';
import { InputSettings } from '../components/InputSettings';

const STEPS = [
  {
    title: 'Watch the deck',
    body: 'The host relays the H.264 screen encoded by the guest. In development mode this is a labelled simulation.',
  },
  {
    title: 'Join the queue',
    body: 'Pick a nickname. Queue positions, claim windows and sessions are server-authoritative.',
  },
  {
    title: 'Take control',
    body: 'Claim your turn, then use the on-screen Deck, a keyboard, mouse or physical gamepad.',
  },
];

const FEATURES = [
  {
    title: 'One shared machine',
    body: 'A single persistent Bazzite VM. Your settings, library and desktop survive between turns.',
  },
  {
    title: 'Real virtual input',
    body: 'The guest agent creates /dev/uinput gamepad, keyboard and mouse devices inside the VM.',
  },
  {
    title: 'Low-latency video',
    body: 'H.264 over WebSocket, decoded with WebCodecs. One encode, fanned out to every spectator.',
  },
  {
    title: 'Fair turns',
    body: 'Server-timed sessions, a claim window and automatic release of every held button.',
  },
];

export function Home() {
  const { snapshot } = useDeck();
  const [settings, setSettings] = useState(() => loadInputSettings());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [controllerOpen, setControllerOpen] = useState(true);
  const remote = useRemoteInput(settings);

  const updateSettings = (next: typeof settings): void => {
    setSettings(next);
    saveInputSettings(next);
  };

  const session = snapshot?.you.session;
  const queue = snapshot?.you.queue;

  return (
    <div className="home">
      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">
            <span className="eyebrow-dot" /> A SHARED VIRTUAL STEAM DECK
          </span>
          <h1>
            Your turn on a <span className="grad-text">Steam Deck</span>, from any browser.
          </h1>
          <p className="hero-sub">
            {snapshot?.server.simulated
              ? 'This development preview shows a clearly labelled simulation of the deck. In live mode it streams a real Bazzite KDE Plasma VM on VMware Workstation — join the queue and take the controller. No install, no account, no physical Deck.'
              : 'Watch a real Bazzite KDE Plasma virtual machine running on VMware Workstation, join the public queue, then take the controller. No install, no account, no physical Deck.'}
          </p>
          <div className="hero-chips">
            <span className="hero-chip">
              <b>{snapshot?.settings.sessionSeconds ? Math.round(snapshot.settings.sessionSeconds / 60) : 5} min</b> turns
            </span>
            <span className="hero-chip">
              <b>{snapshot?.queue.length ?? 0}</b> in queue
            </span>
            <span className="hero-chip">
              <b>{snapshot?.server.viewers ?? 0}</b> watching
            </span>
            <span className="hero-chip hero-chip-live">
              <i /> {snapshot?.vm.simulated ? 'simulated deck' : 'VMware VM'}
            </span>
          </div>
        </div>
        <div className="hero-aside">
          <div className="hero-spec">
            <span className="hero-spec-label">Virtual hardware</span>
            <dl>
              <div>
                <dt>CPU</dt>
                <dd>
                  AMD64 virtual
                  {snapshot?.vm.cpuCores ? ` · ${snapshot.vm.cpuCores} cores` : ''}
                </dd>
              </div>
              <div>
                <dt>Memory</dt>
                <dd>
                  {snapshot?.vm.memoryMb
                    ? `${(snapshot.vm.memoryMb / 1024).toFixed(1)} GB`
                    : 'Waiting for agent'}{' '}
                  virtual RAM
                </dd>
              </div>
              <div>
                <dt>Display</dt>
                <dd>
                  {snapshot?.vm.resolution && snapshot.vm.resolution !== 'unknown'
                    ? snapshot.vm.resolution
                    : 'Waiting for agent'}
                </dd>
              </div>
              <div>
                <dt>OS</dt>
                <dd>Bazzite KDE Plasma</dd>
              </div>
              <div>
                <dt>GPU</dt>
                <dd>{snapshot?.vm.gpu ?? 'VMware SVGA II'}</dd>
              </div>
            </dl>
            <p>
              Virtual devices, not an AMD Steam Deck APU. <Link to="/about">Read the limits</Link>.
            </p>
          </div>
        </div>
      </section>

      <SessionBanner />

      <div className="home-grid">
        <div className="home-main">
          <PlayerCard
            remote={remote}
            pad={remote.pad}
            settings={settings}
            onOpenSettings={() => setSettingsOpen(true)}
          />
          <DeckBar />

          <section id="controller" className={`controller-card ${remote.canControl ? 'is-live' : ''}`}>
            <header className="section-head">
              <div>
                <h2>Your controller</h2>
                <p>
                  {remote.canControl
                    ? 'Control is live. Every press is sent to the Bazzite VM.'
                    : session
                      ? 'Claim your turn to unlock the controls.'
                      : 'Visible while you wait. It unlocks when you have the deck.'}
                </p>
              </div>
              <div className="section-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setSettingsOpen(true)}
                >
                  Input settings
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setControllerOpen((open) => !open)}
                  aria-expanded={controllerOpen}
                >
                  {controllerOpen ? 'Hide' : 'Show'}
                </button>
              </div>
            </header>

            {controllerOpen && (
              <>
                <DeckController
                  remote={remote}
                  pad={remote.pad}
                  expandedHint={
                    remote.canControl
                      ? 'Keyboard: WASD left stick · arrows D-pad · Space A · mouse looks right stick'
                      : undefined
                  }
                />
                <div className="controller-footer">
                  <span>
                    <b>Keyboard</b> WASD + mouse · <b>Touch</b> multitouch sticks and buttons
                  </span>
                  <span>
                    <b>Gamepad</b> {remote.gamepadName ?? 'none detected'}
                  </span>
                  <button type="button" className="link-btn" onClick={() => setSettingsOpen(true)}>
                    Remap keys
                  </button>
                </div>
              </>
            )}
          </section>

          <section className="home-steps">
            {STEPS.map((step, index) => (
              <article key={step.title} className="home-step">
                <span className="step-number">0{index + 1}</span>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </article>
            ))}
          </section>

          <section className="feature-grid">
            {FEATURES.map((feature) => (
              <article key={feature.title} className="feature">
                <span className="feature-mark" aria-hidden="true" />
                <h3>{feature.title}</h3>
                <p>{feature.body}</p>
              </article>
            ))}
          </section>

          <section className="honesty-card">
            <div>
              <span className="eyebrow">WHAT THIS IS — AND ISN&apos;T</span>
              <h2>A virtual machine, labelled honestly.</h2>
              <p>
                PlayMyDeck runs a real Bazzite KDE Plasma guest inside VMware Workstation. It is not
                physical Steam Deck hardware, and VMware Workstation does not offer GPU passthrough.
                Games that need Vulkan or heavy Proton work may not run well — or at all.
              </p>
            </div>
            <div className="honesty-list">
              <span>Real VM · real Linux · real input devices</span>
              <span>No simulated stream in live mode</span>
              <span>Unsupported features are reported, not faked</span>
            </div>
            <Link to="/faq" className="btn btn-secondary">
              Read the FAQ
            </Link>
          </section>
        </div>

        <aside className="home-rail">
          <QueuePanel />
          <ChatPanel />
        </aside>
      </div>

      {queue && queue.position > 1 && (
        <div className="floating-queue" role="status">
          <span>In queue</span>
          <strong>#{queue.position}</strong>
          <span>~{Math.max(1, Math.round(queue.etaSeconds / 60))} min</span>
        </div>
      )}

      {settingsOpen && (
        <InputSettings
          settings={settings}
          onChange={updateSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
