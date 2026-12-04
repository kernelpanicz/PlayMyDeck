import { Link } from 'react-router-dom';

interface QA {
  q: string;
  a: React.ReactNode;
}

const GROUPS: { title: string; items: QA[] }[] = [
  {
    title: 'The basics',
    items: [
      {
        q: 'Is PlayMyDeck free?',
        a: (
          <p>
            Yes. Watching and joining the queue are free. The deck is a single shared machine, so
            access is time-limited rather than paid. There is no account and no payment flow.
          </p>
        ),
      },
      {
        q: 'Is this a real Steam Deck?',
        a: (
          <p>
            No. PlayMyDeck runs a <strong>virtual machine</strong> on a server. It is not physical
            Steam Deck hardware, and it does not connect to one. The experience is designed to feel
            like a Steam Deck — Steam, a Deck-style controller, a 1280×800 screen and Bazzite KDE
            Plasma — but the components are virtual.
          </p>
        ),
      },
      {
        q: 'Is the Steam Deck virtual?',
        a: (
          <p>
            Yes. The host is an existing <strong>VMware Workstation</strong> guest running{' '}
            <strong>Bazzite KDE Plasma</strong>, a SteamOS-like Linux distribution. PlayMyDeck starts,
            stops and resets that VM, captures its display and forwards authorized input into it.
          </p>
        ),
      },
      {
        q: 'Does it use an emulator?',
        a: (
          <p>
            No. This is <strong>virtualization</strong>, not emulation: the guest runs native AMD64
            code on virtualized hardware. Steam and Bazzite run as they would on a PC. There is no
            Steam Deck emulator and no console emulator in the pipeline.
          </p>
        ),
      },
      {
        q: 'What is the official website?',
        a: (
          <p>
            <a href="https://deck.playmy.net/">https://deck.playmy.net/</a>. Any other domain
            offering PlayMyDeck is unofficial.
          </p>
        ),
      },
    ],
  },
  {
    title: 'Playing',
    items: [
      {
        q: 'Can I play from mobile?',
        a: (
          <p>
            Yes. The site is responsive and the on-screen Deck supports multitouch. Landscape is
            recommended for the controller; portrait stacks the stream and controls. A recent Safari
            or Chrome is required for WebCodecs video decoding.
          </p>
        ),
      },
      {
        q: 'Can I use a controller?',
        a: (
          <p>
            Yes, through the browser Gamepad API. Connect the controller before opening the site,
            press a button so the browser exposes it, and it will be detected. Standard-mapping
            controllers (Xbox, DualSense, DualShock, 8BitDo and most others) map to A/B/X/Y,
            shoulders, triggers, sticks, D-pad, Start and Select.
          </p>
        ),
      },
      {
        q: 'Can I use keyboard and mouse?',
        a: (
          <p>
            Yes. WASD drives the left stick, the arrow keys drive the D-pad, and the mouse can drive
            the right stick or the guest pointer. Every button can be remapped, and mouse sensitivity,
            invert-Y and deadzones are configurable. In Desktop mode, keys and the pointer are sent to
            the guest directly.
          </p>
        ),
      },
      {
        q: 'How long does each turn last?',
        a: (
          <p>
            Five minutes by default, followed by an automatic hand-off. You also get a 20-second
            claim window at the start of your turn; if you do not claim, the turn passes on. The
            operator can change these durations in the dashboard. Idle players are warned after 30
            seconds and lose the turn after a longer timeout.
          </p>
        ),
      },
      {
        q: 'Can I watch without playing?',
        a: (
          <p>
            Absolutely. Spectating is unlimited (subject to server capacity), requires no nickname
            and never takes a queue slot. The stream stays visible while you wait in the queue.
          </p>
        ),
      },
      {
        q: 'Can I choose the game?',
        a: (
          <p>
            You can use whatever is installed in the guest. PlayMyDeck does not include games, does
            not sign in to Steam for you and cannot purchase titles. The library belongs to the
            operator of the VM.
          </p>
        ),
      },
    ],
  },
  {
    title: 'The virtual machine',
    items: [
      {
        q: 'Does it support Steam Gaming Mode?',
        a: (
          <p>
            Bazzite&apos;s deck images normally run a Gamescope session, which needs DRM master. In a
            VMware Workstation guest that is generally unavailable, so PlayMyDeck&apos;s practical
            Gaming Mode is <strong>Bazzite KDE Plasma + Steam Big Picture / Deck UI</strong>{' '}
            (<code>steam -gamepadui</code>) fullscreen at 1280×800. The admin dashboard can switch
            between Gaming and Desktop sessions through the guest agent. The exact command is
            configurable, and failures are reported rather than hidden.
          </p>
        ),
      },
      {
        q: 'Can I access Desktop Mode?',
        a: (
          <p>
            Yes, when the operator enables it. Desktop Mode switches the guest to the Plasma desktop,
            where the virtual mouse and keyboard are useful. You still only control the guest — never
            the host operating system.
          </p>
        ),
      },
      {
        q: 'Is there GPU acceleration?',
        a: (
          <p>
            VMware Workstation offers 3D acceleration through its virtual SVGA adapter, but no Vulkan
            or GPU passthrough. That limits modern Proton titles. PlayMyDeck never claims hardware
            acceleration it does not have; the dashboard shows the actual virtual GPU. Real GPU
            acceleration would require a bare-metal Linux host with VFIO passthrough.
          </p>
        ),
      },
      {
        q: 'Why is there no audio?',
        a: (
          <p>
            Audio capture is not enabled in this build. The video player is intentionally video-only,
            and the volume control is disabled rather than faking a soundtrack. The guest&apos;s audio
            still works locally on the VM.
          </p>
        ),
      },
      {
        q: 'What happens if the server goes offline?',
        a: (
          <p>
            Held inputs are released immediately, the video shows an offline state and the queue and
            session are restored from disk when the server returns. Absolute end times mean a restart
            cannot extend anyone&apos;s turn. The VM itself keeps its state.
          </p>
        ),
      },
      {
        q: 'Is the environment persistent?',
        a: (
          <p>
            Yes. The VM disk persists between sessions and players; it is not rebooted after every
            turn. Only an administrator can reset it, and the reset reverts to a snapshot the
            operator created.
          </p>
        ),
      },
      {
        q: 'How is abuse prevented?',
        a: (
          <p>
            Only the active, claimed player can send input — the server checks every batch. Timers are
            server-side, chat has rate limits and moderation, and administrative endpoints require a
            signed HttpOnly cookie. The guest agent link requires a shared token.
          </p>
        ),
      },
    ],
  },
];

export function Faq() {
  return (
    <div className="page">
      <header className="page-hero">
        <span className="eyebrow">FREQUENTLY ASKED</span>
        <h1>Honest answers about a virtual Steam Deck.</h1>
        <p>
          PlayMyDeck is a real virtualized Linux gaming environment, not physical Deck hardware and
          not a fake stream. Where something is not supported, it is stated here.
        </p>
      </header>

      <div className="faq-groups">
        {GROUPS.map((group) => (
          <section key={group.title} className="faq-group">
            <h2>{group.title}</h2>
            {group.items.map((item) => (
              <details key={item.q} className="faq-item">
                <summary>
                  <span>{item.q}</span>
                  <i aria-hidden="true">+</i>
                </summary>
                <div className="faq-answer">{item.a}</div>
              </details>
            ))}
          </section>
        ))}
      </div>

      <div className="page-cta">
        <div>
          <h2>Still curious?</h2>
          <p>
            Read the <Link to="/about">architecture and limitations</Link>, or check the{' '}
            <Link to="/status">live server status</Link>.
          </p>
        </div>
        <Link to="/" className="btn btn-primary btn-lg">
          Watch the deck
        </Link>
      </div>
    </div>
  );
}
