import { useEffect, useRef, useState } from 'react';
import type { StreamInfo } from '@shared/protocol';
import { useDeck } from '../lib/deck';
import type { InputSettings } from '../lib/settings';
import type { PadVisual, RemoteInput } from './controller/useRemoteInput';
import { H264Player } from './stream/H264Player';
import { SimDisplay } from './stream/SimDisplay';

interface Props {
  remote: RemoteInput;
  pad: PadVisual;
  settings: InputSettings;
  onOpenSettings: () => void;
}

function connectionQuality(rtt: number | null): string {
  if (rtt === null) return 'measuring';
  if (rtt < 80) return 'excellent';
  if (rtt < 160) return 'good';
  if (rtt < 300) return 'fair';
  return 'poor';
}

export function PlayerCard({ remote, pad, settings, onOpenSettings }: Props) {
  const { snapshot, streamInfo, connected, rtt, tick, actions } = useDeck();
  const stageRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const stream: StreamInfo | null = streamInfo ?? snapshot?.stream ?? null;
  const stats = snapshot?.streamStats;
  const transport = stream?.transport ?? 'unavailable';
  const viewers = tick?.viewers ?? snapshot?.server.viewers ?? 0;
  const live = transport === 'websocket-h264';

  useEffect(() => {
    const onChange = (): void => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullscreen = (): void => {
    const stage = stageRef.current;
    if (!stage) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void stage.requestFullscreen?.().catch(() => undefined);
    }
  };

  const capturePointer = (): void => {
    if (!remote.canControl) return;
    remote.setMouseCaptured(true);
    const stage = stageRef.current;
    if (stage && settings.pointerLock && document.pointerLockElement !== stage) {
      void stage.requestPointerLock?.();
    }
  };

  return (
    <section className="player-card" aria-label="Virtual Steam Deck live player">
      <div
        ref={stageRef}
        className={`player-stage ${fullscreen ? 'is-fullscreen' : ''}`}
        onPointerEnter={() => remote.setMouseCaptured(true)}
        onPointerLeave={() => remote.setMouseCaptured(false)}
        onPointerDown={capturePointer}
        onClick={() => {
          if (remote.canControl && settings.pointerLock) capturePointer();
        }}
      >
        <div className="stage-glow" aria-hidden="true" />

        {transport === 'websocket-h264' && stream && <H264Player stream={stream} />}
        {transport === 'simulated' && <SimDisplay pad={pad} />}
        {transport === 'unavailable' && (
          <div className="player-offline">
            <div className="offline-icon" aria-hidden="true">
              <span />
            </div>
            <h3>Virtual deck offline</h3>
            <p>{stream?.reason ?? 'The guest agent is not connected.'}</p>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                actions.requestKeyframe();
                actions.subscribeVideo();
              }}
            >
              Try again
            </button>
          </div>
        )}

        <div className="stage-top">
          <span className={`live-pill ${live ? 'is-live' : transport === 'simulated' ? 'is-sim' : 'is-off'}`}>
            <i aria-hidden="true" />
            {live ? 'LIVE' : transport === 'simulated' ? 'SIMULATED' : 'OFFLINE'}
          </span>
          <span className="stage-pill">{viewers} watching</span>
        </div>

        <div className="stage-bottom">
          <div className="stage-game">
            <span className="stage-label">Now on the deck</span>
            <strong>{snapshot?.vm.currentGame ?? 'No game running'}</strong>
          </div>
          <div className="stage-player">
            <span className="stage-label">Player</span>
            <strong>{snapshot?.queue.current?.nickname ?? 'Waiting for the next player'}</strong>
          </div>
        </div>

        {!connected && (
          <div className="stage-disconnected">
            <div className="overlay-spinner" aria-hidden="true" />
            <span>Reconnecting to PlayMyDeck…</span>
          </div>
        )}

        {statsOpen && (
          <div className="stats-overlay">
            <h4>Stream statistics</h4>
            <dl>
              <div>
                <dt>Transport</dt>
                <dd>{transport === 'websocket-h264' ? 'H.264 over WebSocket' : transport}</dd>
              </div>
              <div>
                <dt>Resolution</dt>
                <dd>{stream ? `${stream.width} × ${stream.height}` : '—'}</dd>
              </div>
              <div>
                <dt>Encoder / relay</dt>
                <dd>{stats ? `${stats.fps} fps · ${stats.kbps} kbps` : '—'}</dd>
              </div>
              <div>
                <dt>Video codec</dt>
                <dd>{stream?.codecString ?? 'waiting'}</dd>
              </div>
              <div>
                <dt>Client decode</dt>
                <dd>{statsOpen ? 'live' : '—'}</dd>
              </div>
              <div>
                <dt>Control latency</dt>
                <dd>{rtt === null ? '—' : `${rtt} ms RTT`}</dd>
              </div>
              <div>
                <dt>Quality</dt>
                <dd>{stream?.quality ?? '—'}</dd>
              </div>
              <div>
                <dt>Audio</dt>
                <dd>not captured</dd>
              </div>
            </dl>
            <p className="stats-note">
              Figures come from the relay and this browser. Nothing here is generated.
            </p>
          </div>
        )}
      </div>

      <div className="player-controls">
        <div className="control-group">
          <button type="button" className="icon-btn" onClick={toggleFullscreen} title="Fullscreen">
            <span aria-hidden="true">{fullscreen ? '⤡' : '⤢'}</span>
            <span>{fullscreen ? 'Exit fullscreen' : 'Fullscreen'}</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setStatsOpen((open) => !open)}
            title="Stream statistics"
            aria-pressed={statsOpen}
          >
            <span aria-hidden="true">▤</span>
            <span>Stats</span>
          </button>
          <button type="button" className="icon-btn" onClick={onOpenSettings} title="Input settings">
            <span aria-hidden="true">⚙</span>
            <span>Input</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled
            title="Audio capture is not enabled in this build"
          >
            <span aria-hidden="true">🔇</span>
            <span>Muted</span>
          </button>
        </div>
        <div className="control-group control-meta">
          <span className={`quality quality-${stream?.quality ?? 'balanced'}`}>
            {stream ? `${stream.quality} · ${stream.width}×${stream.height}` : 'no stream'}
          </span>
          <span className={`latency latency-${connectionQuality(rtt)}`}>
            {rtt === null ? 'measuring latency' : `${rtt} ms · ${connectionQuality(rtt)}`}
          </span>
        </div>
      </div>
    </section>
  );
}
