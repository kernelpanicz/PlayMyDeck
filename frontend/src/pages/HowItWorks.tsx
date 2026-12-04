import { Link } from 'react-router-dom';

const STEPS = [
  {
    title: 'Visit PlayMyDeck',
    body: 'Open deck.playmy.net in a modern desktop or mobile browser. No account, install or plugin is required.',
  },
  {
    title: 'Watch the virtual deck',
    body: 'In live mode the player shows the actual Bazzite KDE Plasma guest, captured from the VM display. The development preview is a labelled simulation.',
  },
  {
    title: 'Choose a nickname',
    body: 'The nickname appears in the queue and chat. It is tied to a signed cookie so a refresh keeps your place.',
  },
  {
    title: 'Join the queue',
    body: 'One shared deck means one active player. Your position, the people ahead and an estimate update in real time.',
  },
  {
    title: 'Wait for your turn',
    body: 'Keep watching while you wait. Browser and sound notifications fire when you are next and when your turn starts.',
  },
  {
    title: 'Claim your controller',
    body: 'You get a short claim window. If you do not claim, the deck moves to the next player automatically.',
  },
  {
    title: 'Play remotely',
    body: 'Your on-screen Deck, keyboard, mouse or physical gamepad is authorized and forwarded to real virtual input devices.',
  },
  {
    title: 'Pass control on',
    body: 'When the turn timer ends, the server releases every held button and starts the next player. The VM keeps running.',
  },
];

export function HowItWorks() {
  return (
    <div className="page">
      <header className="page-hero">
        <span className="eyebrow">HOW IT WORKS</span>
        <h1>From spectator to player in eight steps.</h1>
        <p>
          PlayMyDeck is a queue in front of one persistent virtual Steam Deck. Everything that
          matters — the VM, the capture, the input devices and the timer — runs server-side.
        </p>
      </header>

      <section className="steps-grid">
        {STEPS.map((step, index) => (
          <article key={step.title} className="step-card">
            <span className="step-index">{String(index + 1).padStart(2, '0')}</span>
            <h3>{step.title}</h3>
            <p>{step.body}</p>
          </article>
        ))}
      </section>

      <section className="page-section">
        <header className="section-head">
          <div>
            <h2>Architecture</h2>
            <p>Every arrow below is a real connection, not a diagram-only promise.</p>
          </div>
          <Link className="btn btn-secondary btn-sm" to="/status">
            Live status
          </Link>
        </header>

        <div className="arch">
          <div className="arch-node">
            <span className="arch-kicker">Visitors</span>
            <h3>Browsers</h3>
            <p>React app · WebSocket · WebCodecs decode · on-screen controller</p>
            <div className="arch-tags">
              <span>HTTPS</span>
              <span>WSS</span>
              <span>H.264</span>
            </div>
          </div>
          <div className="arch-link">
            <span>one encoded stream</span>
            <i />
            <span>authorized input</span>
          </div>
          <div className="arch-node arch-node-accent">
            <span className="arch-kicker">Windows host</span>
            <h3>PlayMyDeck server</h3>
            <p>Queue · sessions · chat · auth · fan-out · VMware control via vmrun</p>
            <div className="arch-tags">
              <span>Node/Bun</span>
              <span>WebSocket</span>
              <span>vmrun</span>
            </div>
          </div>
          <div className="arch-link">
            <span>TCP 8790 · token</span>
            <i />
            <span>video + input</span>
          </div>
          <div className="arch-node">
            <span className="arch-kicker">VMware Workstation</span>
            <h3>Bazzite guest</h3>
            <p>Guest agent · /dev/uinput gamepad · capture · H.264 encoder · Steam</p>
            <div className="arch-tags">
              <span>KDE Plasma</span>
              <span>uinput</span>
              <span>ffmpeg · libx264</span>
            </div>
          </div>
        </div>
      </section>

      <section className="page-section two-col">
        <div>
          <h2>The virtual hardware profile</h2>
          <p className="section-lead">
            PlayMyDeck does not claim to contain a Steam Deck APU. These are the virtual devices the
            guest actually sees, and they are shown the same way in the dashboard.
          </p>
          <table className="spec-table">
            <thead>
              <tr>
                <th>Component</th>
                <th>Configured</th>
                <th>Nature</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>CPU</td>
                <td>4–8 AMD64 vCPUs</td>
                <td>VMware virtual CPU</td>
              </tr>
              <tr>
                <td>Memory</td>
                <td>16 GB</td>
                <td>Virtual RAM</td>
              </tr>
              <tr>
                <td>GPU</td>
                <td>VMware SVGA II</td>
                <td>Virtual, no passthrough</td>
              </tr>
              <tr>
                <td>Display</td>
                <td>1280 × 800 (16:10)</td>
                <td>Virtual display</td>
              </tr>
              <tr>
                <td>Controller</td>
                <td>PlayMyDeck Virtual Gamepad</td>
                <td>uinput device in the guest</td>
              </tr>
              <tr>
                <td>OS</td>
                <td>Bazzite KDE Plasma</td>
                <td>SteamOS-like Linux guest</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="callout">
          <h3>What is not claimed</h3>
          <ul>
            <li>No GPU passthrough or Vulkan acceleration on VMware Workstation.</li>
            <li>Gamescope Gaming Mode generally cannot take DRM master in a VMware guest.</li>
            <li>No audio capture in this build.</li>
            <li>No copy of your Steam library is provided; games are operator-supplied.</li>
          </ul>
          <p>
            These are engineering constraints of running a SteamOS-like desktop in a virtual machine,
            documented in <Link to="/faq">the FAQ</Link> and in the repository.
          </p>
        </div>
      </section>

      <section className="page-section">
        <h2>Fairness and safety rules</h2>
        <div className="rule-grid">
          <article>
            <h3>Only one player</h3>
            <p>Input is authorized per viewer and per session. Spectators are read-only at the server.</p>
          </article>
          <article>
            <h3>Server time wins</h3>
            <p>Claim windows and session ends are absolute timestamps persisted on the server.</p>
          </article>
          <article>
            <h3>Nothing stays held</h3>
            <p>Disconnect, expiry, skip or admin action releases every button, key, stick and trigger.</p>
          </article>
          <article>
            <h3>Your place survives</h3>
            <p>The queue is persisted to disk and tied to a signed cookie, not to a browser timer.</p>
          </article>
        </div>
      </section>

      <div className="page-cta">
        <div>
          <h2>Ready to take the deck?</h2>
          <p>Watch for a minute, then join the queue. Watching is always free.</p>
        </div>
        <Link to="/" className="btn btn-primary btn-lg">
          Open the live deck
        </Link>
      </div>
    </div>
  );
}
