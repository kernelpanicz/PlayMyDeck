import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { PublicStatus } from '@shared/protocol';
import { getPublicStatus } from '../lib/api';
import { duration, relativeAge, titleCase } from '../lib/format';

export function StatusPage() {
  const [status, setStatus] = useState<PublicStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const next = await getPublicStatus();
      setStatus(next);
      setError(null);
    } catch (loadError) {
      setError((loadError as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [load]);

  return (
    <div className="page">
      <header className="page-hero">
        <span className="eyebrow">SERVER STATUS</span>
        <h1>Everything that is actually running.</h1>
        <p>
          Polled every five seconds from the server. Simulated development hardware is labelled and
          never presented as a live VM or stream.
        </p>
      </header>

      {error && (
        <div className="inline-alert bad">
          <strong>Could not reach the status API.</strong>
          <span>{error}</span>
        </div>
      )}

      {loading && !status && <div className="panel status-loading">Loading status…</div>}

      {status && (
        <>
          <div className="status-grid">
            <article className="status-card">
              <span className="status-label">PlayMyDeck server</span>
              <strong className="status-value">
                <i className="status-dot ok" /> Online
              </strong>
              <dl>
                <div>
                  <dt>Version</dt>
                  <dd>{status.server.version}</dd>
                </div>
                <div>
                  <dt>Uptime</dt>
                  <dd>{duration(status.server.uptimeSeconds)}</dd>
                </div>
                <div>
                  <dt>Watchers</dt>
                  <dd>{status.server.viewers}</dd>
                </div>
                <div>
                  <dt>Mode</dt>
                  <dd>{status.server.providerMode}</dd>
                </div>
              </dl>
            </article>

            <article className="status-card">
              <span className="status-label">Virtual machine</span>
              <strong className="status-value">
                <i className={`status-dot ${status.vm.state === 'running' ? 'ok' : status.vm.state === 'error' ? 'bad' : 'warn'}`} />
                {titleCase(status.vm.state)}
                {status.vm.simulated && <span className="tag warn">simulated</span>}
              </strong>
              <dl>
                <div>
                  <dt>Name</dt>
                  <dd>{status.vm.name}</dd>
                </div>
                <div>
                  <dt>OS</dt>
                  <dd>{status.vm.os}</dd>
                </div>
                <div>
                  <dt>Display</dt>
                  <dd>{status.vm.resolution}</dd>
                </div>
                <div>
                  <dt>Session</dt>
                  <dd>{titleCase(status.vm.displayMode)} mode</dd>
                </div>
                <div>
                  <dt>Game</dt>
                  <dd>{status.vm.currentGame ?? 'None reported'}</dd>
                </div>
              </dl>
            </article>

            <article className="status-card">
              <span className="status-label">Guest agent</span>
              <strong className="status-value">
                <i className={`status-dot ${status.agent.connected ? 'ok' : 'bad'}`} />
                {status.agent.connected ? 'Connected' : 'Not connected'}
              </strong>
              <dl>
                <div>
                  <dt>Version</dt>
                  <dd>{status.agent.version ?? '—'}</dd>
                </div>
                <div>
                  <dt>Capture</dt>
                  <dd>{status.agent.captureState}</dd>
                </div>
                <div>
                  <dt>Connected</dt>
                  <dd>{status.agent.connectedAt ? relativeAge(status.agent.connectedAt) : '—'}</dd>
                </div>
              </dl>
            </article>

            <article className="status-card">
              <span className="status-label">Stream</span>
              <strong className="status-value">
                <i
                  className={`status-dot ${
                    status.stream.transport === 'websocket-h264'
                      ? 'ok'
                      : status.stream.transport === 'simulated'
                        ? 'warn'
                        : 'bad'
                  }`}
                />
                {status.stream.transport === 'websocket-h264'
                  ? 'Live H.264'
                  : status.stream.transport === 'simulated'
                    ? 'Simulated preview'
                    : 'Offline'}
              </strong>
              <dl>
                <div>
                  <dt>Resolution</dt>
                  <dd>
                    {status.stream.width} × {status.stream.height}
                  </dd>
                </div>
                <div>
                  <dt>Relay</dt>
                  <dd>
                    {status.streamStats.fps} fps · {status.streamStats.kbps} kbps
                  </dd>
                </div>
                <div>
                  <dt>Codec</dt>
                  <dd>{status.stream.codecString ?? '—'}</dd>
                </div>
                <div>
                  <dt>Quality</dt>
                  <dd>{status.stream.quality}</dd>
                </div>
              </dl>
            </article>

            <article className="status-card">
              <span className="status-label">Queue</span>
              <strong className="status-value">
                <i className={`status-dot ${status.queue.paused ? 'warn' : 'ok'}`} />
                {status.queue.paused ? 'Paused' : 'Open'}
              </strong>
              <dl>
                <div>
                  <dt>Waiting</dt>
                  <dd>{status.queue.length}</dd>
                </div>
                <div>
                  <dt>Now playing</dt>
                  <dd>{status.queue.currentPlayer ?? 'Nobody'}</dd>
                </div>
              </dl>
            </article>

            <article className="status-card">
              <span className="status-label">VM resources</span>
              <strong className="status-value">
                <i className={`status-dot ${status.vm.usage ? 'ok' : 'warn'}`} />
                {status.vm.usage ? `${Math.round(status.vm.usage.cpuPercent)}% CPU` : 'Not reported'}
              </strong>
              <dl>
                <div>
                  <dt>Memory</dt>
                  <dd>
                    {status.vm.usage
                      ? `${Math.round(status.vm.usage.memUsedMb / 1024)} / ${Math.round(
                          status.vm.usage.memTotalMb / 1024,
                        )} GB`
                      : 'Guest agent offline'}
                  </dd>
                </div>
                <div>
                  <dt>Uptime</dt>
                  <dd>{status.vm.uptimeSeconds ? duration(status.vm.uptimeSeconds) : '—'}</dd>
                </div>
              </dl>
            </article>
          </div>

          {status.stream.reason && (
            <div className="inline-alert warn">
              <strong>Stream note</strong>
              <span>{status.stream.reason}</span>
            </div>
          )}

          <div className="status-actions">
            <Link to="/" className="btn btn-primary">
              Watch the deck
            </Link>
            <Link to="/admin" className="btn btn-secondary">
              Admin dashboard
            </Link>
            <span className="status-timestamp">
              Server time {new Date(status.server.serverTime).toLocaleTimeString()}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
