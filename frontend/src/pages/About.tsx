import { Link } from 'react-router-dom';

export function About() {
  return (
    <div className="page">
      <header className="page-hero">
        <span className="eyebrow">ABOUT PLAYMYDECK</span>
        <h1>One deck. Everyone gets a turn.</h1>
        <p>
          PlayMyDeck is a public cloud-gaming experiment: a single SteamOS-like virtual machine,
          streamed to the browser, with a fair queue and a controller that actually works.
        </p>
      </header>

      <section className="page-section prose">
        <h2>Why build this?</h2>
        <p>
          Cloud gaming usually means a dedicated machine per player. PlayMyDeck does the opposite: it
          shares one virtual Steam Deck and makes spectating part of the experience. You can watch
          someone play, see the queue move, then take over without reinstalling anything. The deck
          keeps its state between players, like a console sitting in a living room.
        </p>
        <p>
          The project is deliberately honest about what it is. It runs a real Bazzite KDE Plasma guest
          inside VMware Workstation on a Windows host. It is not physical Steam Deck hardware, and it
          does not pretend to be.
        </p>
      </section>

      <section className="page-section">
        <h2>Built from</h2>
        <div className="stack-grid">
          <article className="stack-card">
            <h3>Frontend</h3>
            <p>React, TypeScript, Vite, hand-written CSS, WebSocket, WebCodecs, Gamepad API.</p>
          </article>
          <article className="stack-card">
            <h3>Server</h3>
            <p>
              TypeScript on Bun or Node, <code>ws</code> for the browser hub, durable JSON state,
              server-authoritative timers, signed HttpOnly cookies.
            </p>
          </article>
          <article className="stack-card">
            <h3>Transport</h3>
            <p>
              One H.264 encode from the guest, relayed to every viewer over WebSocket and decoded with
              WebCodecs. No per-viewer re-encode, no TURN relay.
            </p>
          </article>
          <article className="stack-card">
            <h3>Virtualization</h3>
            <p>
              VMware Workstation guest running Bazzite KDE Plasma, controlled with <code>vmrun</code>.
            </p>
          </article>
          <article className="stack-card">
            <h3>Input</h3>
            <p>
              A Python guest agent creates a real Xbox-compatible <code>/dev/uinput</code> gamepad,
              keyboard and mouse inside the VM.
            </p>
          </article>
          <article className="stack-card">
            <h3>Security</h3>
            <p>
              Per-session input authorization, rate limits, moderation, HMAC cookies and a tokenized
              agent link.
            </p>
          </article>
        </div>
      </section>

      <section className="page-section two-col">
        <div>
          <h2>Virtual hardware, clearly labelled</h2>
          <p className="section-lead">
            The interface resembles a Steam Deck because the guest is configured to feel like one.
            The hardware itself is virtual, and the dashboard says so.
          </p>
          <table className="spec-table">
            <tbody>
              <tr>
                <td>Virtual CPU</td>
                <td>AMD64 vCPUs backed by the host, not an AMD Aerith APU</td>
              </tr>
              <tr>
                <td>Virtual GPU</td>
                <td>VMware SVGA II, 3D acceleration only; no Vulkan or passthrough</td>
              </tr>
              <tr>
                <td>Virtual RAM</td>
                <td>16 GB guest memory</td>
              </tr>
              <tr>
                <td>Virtual display</td>
                <td>1280 × 800, 16:10, 60 Hz</td>
              </tr>
              <tr>
                <td>Virtual controller</td>
                <td>uinput gamepad created by the guest agent</td>
              </tr>
              <tr>
                <td>Guest OS</td>
                <td>Bazzite KDE Plasma, a SteamOS-like Fedora Atomic image</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="callout">
          <h3>Known limitations</h3>
          <ul>
            <li>No GPU passthrough on VMware Workstation; heavy Proton games may not run.</li>
            <li>Gamescope session needs DRM master, which the guest usually cannot get.</li>
            <li>No audio capture in this build.</li>
            <li>Video decoding requires WebCodecs (Chrome, Edge, recent Safari).</li>
            <li>One shared machine means one player at a time.</li>
            <li>The Steam library and games are operator-supplied.</li>
          </ul>
          <p>
            <Link to="/faq">Read the full FAQ</Link>
          </p>
        </div>
      </section>

      <section className="page-section prose">
        <h2>Security model</h2>
        <p>
          Visitors only ever control the guest VM through the input gateway, and only while they own a
          claimed session. There is no shell, file access or host control exposed to browsers. The
          guest agent connects out to the host with a shared token, administrative routes require a
          signed HttpOnly cookie and same-origin JSON requests, and every mutating action is
          rate-limited.
        </p>
        <p>
          The queue, chat and settings are persisted as a single JSON document with atomic writes.
          For a single shared deck this removes an entire class of consistency bugs; a multi-deck
          deployment would move the same schema to Postgres and Redis.
        </p>
      </section>

      <div className="page-cta">
        <div>
          <h2>Read the source</h2>
          <p>
            The full stack — frontend, server, guest agent, VMware configuration and deployment — is
            in the repository.
          </p>
        </div>
        <div className="cta-actions">
          <a
            className="btn btn-primary btn-lg"
            href="https://github.com/kernelpanicz/playmydeck"
            target="_blank"
            rel="noreferrer noopener"
          >
            GitHub repository
          </a>
          <Link to="/how-it-works" className="btn btn-secondary btn-lg">
            How it works
          </Link>
        </div>
      </div>
    </div>
  );
}
