import { useEffect, useState } from 'react';
import { useDeck } from '../lib/deck';
import { duration, titleCase, waitTime } from '../lib/format';

function useNow(intervalMs = 500): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function DeckBar() {
  const { snapshot, tick, connected, rtt, offset } = useDeck();
  const now = useNow() + offset;
  if (!snapshot) {
    return (
      <div className="deck-bar deck-bar-skeleton" aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => (
          <span key={index} className="skeleton-chip" />
        ))}
      </div>
    );
  }

  const session = snapshot.queue.current;
  const remaining = session?.endsAt ? Math.max(0, (session.endsAt - now) / 1000) : null;
  const claimLeft = session && !session.claimed ? Math.max(0, (session.claimDeadline - now) / 1000) : null;
  const stream = snapshot.stream;
  const stats = snapshot.streamStats;
  const you = snapshot.you;

  const items: { label: string; value: string; tone?: 'good' | 'warn' | 'bad' | 'muted'; hint?: string }[] = [
    {
      label: 'Virtual deck',
      value: snapshot.vm.simulated ? `${titleCase(snapshot.vm.state)} · simulated` : titleCase(snapshot.vm.state),
      tone: snapshot.vm.state === 'running' ? 'good' : snapshot.vm.state === 'error' ? 'bad' : 'warn',
      hint: snapshot.vm.os,
    },
    {
      label: 'Display',
      value: snapshot.vm.resolution ?? '—',
      tone: 'muted',
      hint: `${snapshot.vm.displayMode} mode`,
    },
    {
      label: 'Player',
      value: session ? session.nickname : 'open',
      tone: session ? 'good' : 'muted',
      hint: session ? (session.claimed ? 'has control' : 'claim window') : 'queue is empty',
    },
    {
      label: 'Time left',
      value:
        remaining !== null
          ? duration(remaining, 'clock')
          : claimLeft !== null
            ? `${Math.ceil(claimLeft)}s to claim`
            : '—',
      tone: remaining !== null && remaining < 30 ? 'warn' : 'muted',
    },
    {
      label: 'Queue',
      value: `${snapshot.queue.length} waiting`,
      tone: 'muted',
      hint: you.queue ? `you are #${you.queue.position}` : snapshot.settings.queuePaused ? 'paused' : 'open',
    },
    {
      label: 'Viewers',
      value: String(tick?.viewers ?? snapshot.server.viewers),
      tone: 'muted',
    },
    {
      label: 'Stream',
      value: stream.transport === 'websocket-h264' ? `${stats.fps} fps · ${Math.round(stats.kbps / 100) / 10} Mbps` : stream.transport === 'simulated' ? 'simulated' : 'offline',
      tone: stream.transport === 'websocket-h264' ? 'good' : stream.transport === 'simulated' ? 'warn' : 'bad',
      hint: `${stream.width}×${stream.height} · ${stream.quality}`,
    },
    {
      label: 'Connection',
      value: !connected ? 'reconnecting' : rtt === null ? 'measuring' : `${rtt} ms`,
      tone: !connected ? 'bad' : rtt !== null && rtt > 250 ? 'warn' : 'good',
      hint: stream.simulated ? 'control channel only' : 'control channel RTT',
    },
  ];

  return (
    <div className="deck-bar">
      {items.map((item) => (
        <div key={item.label} className={`deck-stat tone-${item.tone ?? 'muted'}`}>
          <span className="deck-stat-label">{item.label}</span>
          <strong className="deck-stat-value">{item.value}</strong>
          {item.hint && <span className="deck-stat-hint">{item.hint}</span>}
        </div>
      ))}
      {you.queue && (
        <div className="deck-stat tone-good wide">
          <span className="deck-stat-label">Your wait</span>
          <strong className="deck-stat-value">{waitTime(you.queue.etaSeconds)}</strong>
          <span className="deck-stat-hint">
            #{you.queue.position} · {you.queue.ahead} ahead
          </span>
        </div>
      )}
    </div>
  );
}
