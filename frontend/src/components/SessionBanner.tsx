import { useEffect, useState } from 'react';
import { useDeck } from '../lib/deck';
import { duration } from '../lib/format';

function useNow(intervalMs = 250): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function SessionBanner() {
  const { snapshot, actions, offset } = useDeck();
  const now = useNow() + offset;
  if (!snapshot) return null;

  const you = snapshot.you;
  const session = you.session;
  const queue = you.queue;

  if (session && !session.claimed) {
    const left = Math.max(0, Math.ceil((session.claimDeadline - now) / 1000));
    return (
      <div className="session-banner is-claim">
        <div className="session-banner-copy">
          <span className="session-kicker">YOUR TURN</span>
          <h2>Claim the virtual Steam Deck</h2>
          <p>
            You have <strong>{left}s</strong> to claim. If you do not claim, your turn passes to the
            next player automatically.
          </p>
        </div>
        <div className="session-banner-actions">
          <span className="claim-count">{left}</span>
          <button type="button" className="btn btn-primary btn-lg" onClick={actions.claim}>
            Claim controller
          </button>
        </div>
      </div>
    );
  }

  if (session && session.claimed) {
    const left = session.endsAt ? Math.max(0, (session.endsAt - now) / 1000) : 0;
    const progress = snapshot.settings.sessionSeconds
      ? Math.max(0, Math.min(1, left / snapshot.settings.sessionSeconds))
      : 0;
    return (
      <div className="session-banner is-playing">
        <div className="session-timer" style={{ ['--progress' as string]: String(progress) }}>
          <span>{duration(left, 'clock')}</span>
        </div>
        <div className="session-banner-copy">
          <span className="session-kicker">YOU HAVE CONTROL</span>
          <h2>Play your turn</h2>
          <p>
            The timer is enforced by the server. All held inputs release automatically when the turn
            ends.
          </p>
        </div>
        <div className="session-banner-actions">
          <button type="button" className="btn btn-ghost" onClick={actions.leave}>
            End turn early
          </button>
        </div>
      </div>
    );
  }

  if (queue && queue.position === 1) {
    return (
      <div className="session-banner is-next">
        <div className="session-banner-copy">
          <span className="session-kicker">YOUR TURN IS NEXT!</span>
          <h2>Get ready to play</h2>
          <p>Keep this tab open. You will get a claim window the moment the current turn ends.</p>
        </div>
        <div className="session-banner-actions">
          <span className="queue-chip">#{queue.position}</span>
        </div>
      </div>
    );
  }

  if (queue) {
    return (
      <div className="session-banner is-waiting">
        <div className="session-banner-copy">
          <span className="session-kicker">IN THE QUEUE</span>
          <h2>
            Position #{queue.position} · {queue.ahead} ahead
          </h2>
          <p>Watch the live deck while you wait. We will notify you when you are next.</p>
        </div>
      </div>
    );
  }

  return null;
}
