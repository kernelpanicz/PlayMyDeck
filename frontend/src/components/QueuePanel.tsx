import { useState } from 'react';
import { useDeck } from '../lib/deck';
import { duration, waitTime } from '../lib/format';

export function QueuePanel() {
  const { snapshot, nickname, setNickname, actions } = useDeck();
  const [pending, setPending] = useState(false);
  const [draft, setDraft] = useState(nickname);

  if (!snapshot) {
    return (
      <div className="panel queue-panel">
        <div className="panel-head">
          <h2>Queue</h2>
        </div>
        <div className="queue-empty">Connecting to the deck…</div>
      </div>
    );
  }

  const you = snapshot.you;
  const settings = snapshot.settings;
  const current = snapshot.queue.current;

  const join = (): void => {
    const value = (draft || nickname).trim();
    if (value.length < 2) return;
    setNickname(value);
    setPending(true);
    actions.join(value);
    window.setTimeout(() => setPending(false), 1200);
  };

  return (
    <section className="panel queue-panel" aria-label="Queue">
      <header className="panel-head">
        <h2>Queue</h2>
        <span className="panel-meta">
          {settings.queuePaused ? 'paused' : `${snapshot.queue.length} waiting`}
        </span>
      </header>

      {settings.queuePaused && (
        <div className="inline-alert warn">
          <strong>The queue is paused.</strong>
          <span>An administrator will reopen it shortly. The current turn is unaffected.</span>
        </div>
      )}

      {you.muted && (
        <div className="inline-alert bad">
          <strong>You are muted.</strong>
          <span>You cannot join the queue while muted.</span>
        </div>
      )}

      {you.session ? (
        <div className="queue-you">
          <span className={`queue-badge ${you.session.claimed ? 'is-playing' : 'is-claiming'}`}>
            {you.session.claimed ? 'You have control' : 'Claim your turn'}
          </span>
          <p className="queue-hint">
            {you.session.claimed
              ? 'Your session is running. The timer is server-authoritative.'
              : `You have ${Math.max(0, Math.ceil((you.session.claimDeadline - Date.now()) / 1000))} seconds to claim the controller.`}
          </p>
          {!you.session.claimed && (
            <button type="button" className="btn btn-primary btn-block" onClick={actions.claim}>
              Claim controller
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-block" onClick={actions.leave}>
            End my turn
          </button>
        </div>
      ) : you.queue ? (
        <div className="queue-you">
          <div className="queue-position">
            <span className="queue-position-number">#{you.queue.position}</span>
            <div>
              <strong>You are in the queue</strong>
              <p>
                {you.queue.ahead === 0
                  ? 'You are next — keep this tab open.'
                  : `${you.queue.ahead} ${you.queue.ahead === 1 ? 'person' : 'people'} ahead`}
              </p>
            </div>
          </div>
          <div className="queue-eta">
            <span>Estimated wait</span>
            <strong>{waitTime(you.queue.etaSeconds)}</strong>
          </div>
          <button type="button" className="btn btn-ghost btn-block" onClick={actions.leave}>
            Leave queue
          </button>
        </div>
      ) : (
        <form
          className="queue-join"
          onSubmit={(event) => {
            event.preventDefault();
            join();
          }}
        >
          <label htmlFor="nickname">Nickname</label>
          <input
            id="nickname"
            className="input"
            value={draft}
            maxLength={18}
            autoComplete="nickname"
            placeholder="e.g. kernelpanicz"
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => {
              if (draft.trim().length >= 2) actions.saveNickname(draft.trim());
            }}
          />
          <button
            type="submit"
            className="btn btn-primary btn-block"
            disabled={pending || settings.queuePaused || draft.trim().length < 2}
          >
            {settings.queuePaused ? 'Queue paused' : pending ? 'Joining…' : 'Join queue'}
          </button>
          <p className="queue-fineprint">
            Free · {duration(settings.sessionSeconds)} turns · {settings.claimSeconds}s to claim ·
            one shared deck
          </p>
        </form>
      )}

      <div className="queue-current">
        <div>
          <span className="label">Now playing</span>
          <strong>{current?.nickname ?? 'Nobody yet'}</strong>
          {current && <span className="sub">{current.claimed ? 'has control' : 'claiming…'}</span>}
        </div>
        <div>
          <span className="label">Up next</span>
          <strong>{snapshot.queue.next ?? '—'}</strong>
        </div>
      </div>

      {snapshot.queue.waiting.length > 0 && (
        <ol className="queue-list">
          {snapshot.queue.waiting.slice(0, 10).map((entry) => (
            <li key={entry.id} className={entry.isYou ? 'is-you' : ''}>
              <span className="queue-list-position">{entry.position}</span>
              <span className="queue-list-name">{entry.nickname}</span>
              <span className="queue-list-eta">{waitTime((snapshot.queue.averageWaitSeconds ?? 0) * (entry.position - 1))}</span>
            </li>
          ))}
        </ol>
      )}

      <p className="queue-note">
        Watching is always free and never requires a turn. Refresh-safe: your place is tied to a
        signed session cookie.
      </p>
    </section>
  );
}
