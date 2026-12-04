import { useEffect, useState } from 'react';
import { NavLink, Link } from 'react-router-dom';
import { useDeck } from '../lib/deck';
import { APP_NAME, OFFICIAL_ORIGIN } from '@shared/protocol';
import { Logo } from './Logo';

const NAV = [
  { to: '/', label: 'Play', end: true },
  { to: '/how-it-works', label: 'How It Works' },
  { to: '/faq', label: 'FAQ' },
  { to: '/about', label: 'About' },
  { to: '/status', label: 'Server Status' },
];

export function Layout({ children }: { children: React.ReactNode }) {
  const { snapshot, connected, toasts, actions } = useDeck();
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = (): void => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    setMenuOpen(false);
  }, [children]);

  const simulated = snapshot?.server.simulated ?? false;
  const agentConnected = snapshot?.stream.agentConnected ?? false;
  const deckOnline = simulated || agentConnected;
  const viewers = snapshot?.server.viewers ?? 0;
  const linkLabel = !connected
    ? 'reconnecting'
    : !snapshot
      ? 'connecting'
      : simulated
        ? 'simulation online'
        : agentConnected
          ? 'deck online'
          : 'agent offline';

  return (
    <div className="site">
      {simulated && (
        <div className="dev-strip" role="status">
          <span className="dev-strip-dot" />
          DEVELOPMENT MODE — the deck is a labelled simulation. Set <code>PMD_MODE=live</code> with
          your Bazzite VM and guest agent for the real virtual Steam Deck.
        </div>
      )}

      <header className={`nav ${scrolled ? 'is-scrolled' : ''}`}>
        <div className="nav-inner">
          <Link to="/" className="nav-brand" aria-label="PlayMyDeck home">
            <Logo />
          </Link>
          <nav className="nav-links" aria-label="Main">
            {NAV.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) => `nav-link ${isActive ? 'is-active' : ''}`}
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className="nav-actions">
            <span
              className={`conn-pill ${connected && deckOnline ? 'is-online' : 'is-offline'}`}
              title={
                !connected
                  ? 'Reconnecting to the PlayMyDeck server'
                  : deckOnline
                    ? 'The deck is online'
                    : 'Connected to PlayMyDeck, but the guest agent is offline'
              }
            >
              <i aria-hidden="true" />
              {linkLabel}
            </span>
            <span className="viewer-pill" title="Spectators connected now">
              {viewers} watching
            </span>
            <Link to="/admin" className="btn btn-secondary btn-sm">
              Admin
            </Link>
            <button
              type="button"
              className="menu-btn"
              aria-label="Toggle navigation"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <span />
              <span />
            </button>
          </div>
        </div>
        {menuOpen && (
          <nav className="mobile-nav" aria-label="Mobile">
            {NAV.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) => `mobile-link ${isActive ? 'is-active' : ''}`}
                onClick={() => setMenuOpen(false)}
              >
                {item.label}
              </NavLink>
            ))}
            <Link to="/admin" className="mobile-link" onClick={() => setMenuOpen(false)}>
              Admin
            </Link>
          </nav>
        )}
      </header>

      <main className="site-main">{children}</main>

      <footer className="footer">
        <div className="footer-inner">
          <div className="footer-brand">
            <Logo />
            <p>
              One shared virtual Steam Deck running Bazzite KDE Plasma in a VMware Workstation VM,
              streamed to your browser.
            </p>
            <span className="footer-domain">{OFFICIAL_ORIGIN.replace('https://', '')}</span>
          </div>
          <div className="footer-col">
            <h4>Play</h4>
            <Link to="/">Live deck</Link>
            <Link to="/how-it-works">How it works</Link>
            <Link to="/faq">FAQ</Link>
            <Link to="/status">Server status</Link>
          </div>
          <div className="footer-col">
            <h4>Project</h4>
            <Link to="/about">About {APP_NAME}</Link>
            <a href="https://github.com/kernelpanicz/playmydeck" rel="noreferrer noopener" target="_blank">
              Source on GitHub
            </a>
            <Link to="/admin">Admin dashboard</Link>
          </div>
          <div className="footer-note">
            <h4>Honest by design</h4>
            <p>
              This is a virtual machine, not physical Steam Deck hardware. There is no GPU
              passthrough on VMware Workstation, and unsupported features are reported rather than
              simulated. Development mode is labelled in the interface.
            </p>
          </div>
        </div>
        <div className="footer-bottom">
          <span>© {new Date().getFullYear()} PlayMyDeck</span>
          <span>Built for the browser · Keyboard, mouse, touch and gamepad</span>
        </div>
      </footer>

      <div className="toasts" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast toast-${toast.level}`}>
            <div>
              {toast.title && <strong>{toast.title}</strong>}
              <p>{toast.message}</p>
            </div>
            <button type="button" aria-label="Dismiss" onClick={() => actions.dismissToast(toast.id)}>
              ✕
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
