import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AdminState, Settings, StreamQuality } from '@shared/protocol';
import { STREAM_QUALITY_PRESETS } from '@shared/protocol';
import {
  adminAction,
  adminLogin,
  adminLogout,
  getAdminState,
  saveSettings,
} from '../lib/api';
import { clockTime, duration, relativeAge, titleCase } from '../lib/format';

type AuthState = 'checking' | 'in' | 'out';
type Notice = { level: 'ok' | 'err'; text: string } | null;

function StatusDot({ tone }: { tone: 'ok' | 'warn' | 'bad' | 'idle' }) {
  return <i className={`status-dot ${tone}`} aria-hidden="true" />;
}

function Card({
  title,
  subtitle,
  actions,
  children,
  wide,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <section className={`card ${wide ? 'card-wide' : ''}`}>
      <header className="card-head">
        <div>
          <h2>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {actions && <div className="card-actions">{actions}</div>}
      </header>
      <div className="card-body">{children}</div>
    </section>
  );
}

function KV({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="kv">
      {items.map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Admin() {
  const [auth, setAuth] = useState<AuthState>('checking');
  const [state, setState] = useState<AdminState | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [draft, setDraft] = useState<Partial<Settings>>({});
  const [logLevel, setLogLevel] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const draftTouched = useRef(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      const next = await getAdminState();
      setState(next);
      setAuth('in');
      setLoadError(null);
      setDraft((current) => (draftTouched.current ? current : next.settings));
    } catch (error) {
      const message = (error as Error).message;
      if (/admin|401|auth/i.test(message)) {
        setAuth('out');
      } else {
        setLoadError(message);
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (auth !== 'in') return;
    const timer = window.setInterval(() => void load(), 2500);
    return () => window.clearInterval(timer);
  }, [auth, load]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 7000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const run = useCallback(
    async (key: string, action: () => Promise<{ ok?: boolean; message?: string }>): Promise<void> => {
      setBusy(key);
      try {
        const result = await action();
        setNotice({
          level: result.ok === false ? 'err' : 'ok',
          text: result.message ?? 'Done.',
        });
        await load();
      } catch (error) {
        setNotice({ level: 'err', text: (error as Error).message });
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  const login = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy('login');
    try {
      await adminLogin(password);
      setPassword('');
      setAuth('checking');
      await load();
    } catch (error) {
      setNotice({ level: 'err', text: (error as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const copy = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice({ level: 'ok', text: 'Copied to clipboard.' });
    } catch {
      setNotice({ level: 'err', text: 'Clipboard is unavailable in this browser.' });
    }
  };

  const filteredLogs = useMemo(() => {
    if (!state) return [];
    return state.logs.filter((entry) => logLevel === 'all' || entry.level === logLevel).slice(-160);
  }, [state, logLevel]);

  if (auth === 'checking' && !state) {
    return (
      <div className="page admin">
        <div className="admin-login card">
          <div className="overlay-spinner" aria-hidden="true" />
          <p>Checking administrator session…</p>
        </div>
      </div>
    );
  }

  if (auth === 'out' || !state) {
    return (
      <div className="page admin">
        <div className="admin-login card">
          <span className="eyebrow">ADMIN</span>
          <h1>Administrator sign in</h1>
          <p>
            The password is generated on first boot and stored in{' '}
            <code>data/admin-password.txt</code>, or supplied with <code>ADMIN_PASSWORD</code>.
          </p>
          {notice && <div className={`inline-alert ${notice.level === 'err' ? 'bad' : 'ok'}`}>{notice.text}</div>}
          {loadError && <div className="inline-alert bad">{loadError}</div>}
          <form onSubmit={login}>
            <label className="field">
              <span>Password</span>
              <input
                className="input"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoFocus
              />
            </label>
            <button type="submit" className="btn btn-primary btn-block" disabled={busy === 'login' || !password}>
              {busy === 'login' ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
          <p className="admin-note">
            Admin endpoints use a signed HttpOnly cookie, same-origin JSON requests and login
            throttling. Nothing here is exposed to public routes.
          </p>
        </div>
      </div>
    );
  }

  const vm = state.vm;
  const agent = state.agent;
  const settings = state.settings;
  const stream = state.snapshot.stream;
  const stats = state.streamStats;
  const queue = state.queue;
  const tokenCommand = 'sudo ./install.sh\nsudo nano /etc/playmydeck/agent.json\nsudo systemctl restart playmydeck-agent';

  return (
    <div className="page admin">
      <header className="admin-top">
        <div>
          <span className="eyebrow">ADMIN DASHBOARD</span>
          <h1>PlayMyDeck control</h1>
          <p>
            {state.system.mode === 'live'
              ? 'Live mode: VMware Workstation and the guest agent.'
              : 'Development mode: the virtual deck is simulated and labelled.'}
          </p>
        </div>
        <div className="admin-badges">
          <span className={`tag ${state.system.mode === 'live' ? 'ok' : 'warn'}`}>{state.system.mode}</span>
          <span className="tag">{state.snapshot.server.viewers} viewers</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void run('logout', async () => {
              await adminLogout();
              setAuth('out');
              setState(null);
              return { ok: true, message: 'Signed out.' };
            })}
          >
            Sign out
          </button>
        </div>
      </header>

      {notice && (
        <div className={`inline-alert ${notice.level === 'err' ? 'bad' : 'ok'} admin-notice`}>
          {notice.text}
        </div>
      )}
      {loadError && <div className="inline-alert bad admin-notice">{loadError}</div>}

      <div className="admin-grid">
        <Card
          title="Virtual machine"
          subtitle={`${vm.provider} · ${vm.os}`}
          actions={
            <span className="card-state">
              <StatusDot tone={vm.state === 'running' ? 'ok' : vm.state === 'error' ? 'bad' : 'warn'} />
              {titleCase(vm.state)}
              {vm.simulated && <span className="tag warn">simulated</span>}
            </span>
          }
          wide
        >
          <KV
            items={[
              ['Name', vm.name],
              ['VMX', <code key="vmx">{vm.vmxPath ?? 'not configured'}</code>],
              ['Display', `${vm.resolution} · ${titleCase(vm.displayMode)} mode`],
              ['Uptime', vm.uptimeSeconds ? duration(vm.uptimeSeconds) : 'unknown (started outside PlayMyDeck)'],
              ['CPU', vm.cpuModel ?? '—'],
              ['Cores', vm.cpuCores ?? '—'],
              ['Memory', vm.memoryMb ? `${vm.memoryMb} MB` : '—'],
              ['GPU', vm.gpu ?? '—'],
              ['Guest IP', vm.guestIp ?? 'not reported (needs open-vm-tools)'],
              ['Current game', vm.currentGame ?? '—'],
              ['Controller', vm.controllerConnected ? vm.controllerName : 'not connected'],
              ['Guest usage', vm.usage ? `${vm.usage.cpuPercent}% CPU · ${Math.round(vm.usage.memUsedMb / 1024)}/${Math.round(vm.usage.memTotalMb / 1024)} GB` : 'guest agent offline'],
            ]}
          />
          {vm.lastError && <div className="inline-alert warn">{vm.lastError}</div>}

          <div className="action-row">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy === 'vm-start'} onClick={() => void run('vm-start', () => adminAction('/api/admin/vm/start'))}>
              Start
            </button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy === 'vm-stop'} onClick={() => void run('vm-stop', () => adminAction('/api/admin/vm/stop'))}>
              Stop (soft)
            </button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy === 'vm-hard'} onClick={() => { if (window.confirm('Force the VM off? Unsaved guest work is lost.')) void run('vm-hard', () => adminAction('/api/admin/vm/stop-hard')); }}>
              Stop (hard)
            </button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy === 'vm-restart'} onClick={() => { if (window.confirm('Restart the VM now?')) void run('vm-restart', () => adminAction('/api/admin/vm/restart')); }}>
              Restart
            </button>
            <button type="button" className="btn btn-danger btn-sm" disabled={busy === 'vm-reset'} onClick={() => { if (window.confirm('Reset the VM to the configured snapshot? Guest changes since the snapshot are lost.')) void run('vm-reset', () => adminAction('/api/admin/vm/reset')); }}>
              Reset to snapshot
            </button>
            <span className="action-divider" />
            <button type="button" className="btn btn-ghost btn-sm" disabled={!agent.connected || busy === 'mode-gaming'} onClick={() => void run('mode-gaming', () => adminAction('/api/admin/vm/mode', { mode: 'gaming' }))}>
              Gaming mode
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={!agent.connected || busy === 'mode-desktop'} onClick={() => void run('mode-desktop', () => adminAction('/api/admin/vm/mode', { mode: 'desktop' }))}>
              Desktop mode
            </button>
          </div>

          {state.system.vmxCandidates.length > 0 && (
            <div className="vmx-list">
              <span>Detected .vmx files</span>
              {state.system.vmxCandidates.slice(0, 6).map((candidate) => (
                <button
                  key={candidate}
                  type="button"
                  className={`vmx-item ${candidate === vm.vmxPath ? 'is-active' : ''}`}
                  onClick={() => void run('vmx', () => adminAction('/api/admin/vm/select', { vmxPath: candidate }))}
                  title={candidate}
                >
                  {candidate}
                </button>
              ))}
            </div>
          )}
        </Card>

        <Card
          title="Guest agent"
          subtitle={`TCP ${state.system.agentPort} · token required`}
          actions={
            <span className="card-state">
              <StatusDot tone={agent.connected ? 'ok' : 'bad'} />
              {agent.connected ? 'connected' : 'offline'}
            </span>
          }
        >
          <KV
            items={[
              ['Version', agent.version ?? '—'],
              ['Host', agent.hostname ?? '—'],
              ['OS', agent.os ?? '—'],
              ['Capture', `${agent.captureBackend ?? '—'} · ${agent.captureState}`],
              ['Gamepad', agent.gamepadName ?? '—'],
              ['Remote', agent.remoteAddress ?? '—'],
              ['Last seen', agent.lastSeenAt ? relativeAge(agent.lastSeenAt) : 'never'],
            ]}
          />
          {agent.error && <div className="inline-alert warn">{agent.error}</div>}

          <div className="token-row">
            <div>
              <span className="label">Shared token</span>
              <code className="token-box">{showToken ? state.system.agentToken : '••••••••••••••••'}</code>
            </div>
            <div className="token-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowToken((value) => !value)}>
                {showToken ? 'Hide' : 'Reveal'}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy(state.system.agentToken)}>
                Copy
              </button>
            </div>
          </div>
          <div className="token-row">
            <div>
              <span className="label">Install on the guest</span>
              <code className="token-box command">{tokenCommand}</code>
            </div>
            <div className="token-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy(tokenCommand)}>
                Copy
              </button>
            </div>
          </div>
          <p className="admin-note">
            In the guest config set <code>host</code> to one of:{' '}
            {state.system.hostAddresses.length ? state.system.hostAddresses.join(', ') : 'none detected'}.
            In VMware NAT use the gateway of the VMnet adapter, keep port{' '}
            {state.system.agentPort}, and paste the shared token above.
          </p>
          <div className="action-row">
            <button type="button" className="btn btn-secondary btn-sm" disabled={!agent.connected || busy === 'agent-restart'} onClick={() => void run('agent-restart', () => adminAction('/api/admin/agent/restart'))}>
              Restart agent
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={!agent.connected} onClick={() => void run('keyframe', () => adminAction('/api/admin/stream/keyframe'))}>
              Force keyframe
            </button>
          </div>
        </Card>

        <Card
          title="Stream"
          subtitle={
            stream.transport === 'websocket-h264'
              ? 'H.264 over WebSocket · one encode, many viewers'
              : stream.transport === 'simulated'
                ? 'Labelled development simulation'
                : 'No stream available'
          }
          actions={<span className="tag">{stream.quality}</span>}
        >
          <KV
            items={[
              ['Transport', stream.transport],
              ['Resolution', `${stream.width} × ${stream.height} @ ${stream.fps}`],
              ['Relay', `${stats.fps} fps · ${stats.kbps} kbps`],
              ['Codec', stream.codecString ?? '—'],
              ['Last frame', stats.lastFrameAgeMs === null ? 'never' : `${stats.lastFrameAgeMs} ms ago`],
              ['Viewers', state.snapshot.server.viewers],
              ['Client decode', state.clientDecode ? `${state.clientDecode.clients} clients · ${state.clientDecode.avgFps} fps · ${state.clientDecode.avgDecodeMs} ms` : 'no reports'],
            ]}
          />
          {stream.reason && <div className="inline-alert warn">{stream.reason}</div>}
          <div className="action-row">
            <label className="field inline">
              <span>Quality</span>
              <select
                className="input"
                value={stream.quality}
                onChange={(event) => void run('quality', () => adminAction('/api/admin/stream/quality', { quality: event.target.value as StreamQuality }))}
              >
                {(Object.keys(STREAM_QUALITY_PRESETS) as StreamQuality[]).map((quality) => (
                  <option key={quality} value={quality}>
                    {STREAM_QUALITY_PRESETS[quality].label}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void run('kf', () => adminAction('/api/admin/stream/keyframe'))}>
              Request keyframe
            </button>
          </div>
        </Card>

        <Card
          title="Queue"
          subtitle={`${queue.waiting.length} waiting · ${settings.queuePaused ? 'paused' : 'open'}`}
          actions={
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void run('pause', () => adminAction('/api/admin/queue/pause', { paused: !settings.queuePaused }))}
            >
              {settings.queuePaused ? 'Resume queue' : 'Pause queue'}
            </button>
          }
        >
          <KV
            items={[
              ['Current player', queue.current ? `${queue.current.nickname} ${queue.current.claimed ? '(playing)' : '(claiming)'}` : 'nobody'],
              ['Session ends', queue.current?.endsAt ? clockTime(queue.current.endsAt) : '—'],
              ['Claim deadline', queue.current?.claimDeadline ? clockTime(queue.current.claimDeadline) : '—'],
              ['Average turn', duration(state.snapshot.queue.averageWaitSeconds)],
            ]}
          />
          <div className="action-row">
            <button type="button" className="btn btn-secondary btn-sm" disabled={!queue.current || busy === 'skip'} onClick={() => void run('skip', () => adminAction('/api/admin/queue/skip'))}>
              Skip player
            </button>
            <button type="button" className="btn btn-danger btn-sm" disabled={!queue.current || busy === 'end'} onClick={() => { if (window.confirm('End the current session now?')) void run('end', () => adminAction('/api/admin/queue/end')); }}>
              End session
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={queue.waiting.length === 0} onClick={() => { if (window.confirm('Clear the whole waiting queue?')) void run('clear', () => adminAction('/api/admin/queue/clear')); }}>
              Clear queue
            </button>
          </div>
          {queue.waiting.length > 0 && (
            <table className="admin-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Nickname</th>
                  <th>Joined</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {queue.waiting.map((entry) => (
                  <tr key={entry.id}>
                    <td>{entry.position}</td>
                    <td>{entry.nickname}</td>
                    <td>{clockTime(entry.joinedAt)}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => void run(`remove-${entry.id}`, () => adminAction('/api/admin/queue/remove', { id: entry.id }))}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <h3 className="subhead">Recent sessions</h3>
          {queue.recent.length === 0 ? (
            <p className="admin-note">No completed sessions yet.</p>
          ) : (
            <table className="admin-table">
              <tbody>
                {queue.recent.slice(0, 6).map((session) => (
                  <tr key={`${session.nickname}-${session.startedAt}`}>
                    <td>{session.nickname}</td>
                    <td>{duration(session.seconds)}</td>
                    <td>{session.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card title="Settings" subtitle="Applied immediately; sessions already running keep their end time." wide>
          <div className="settings-form">
            {(
              [
                ['sessionSeconds', 'Session length (seconds)', 15, 3600],
                ['claimSeconds', 'Claim window (seconds)', 5, 120],
                ['graceSeconds', 'Disconnect grace (seconds)', 5, 300],
                ['inactivityWarnSeconds', 'Idle warning (seconds)', 10, 600],
                ['inactivityEndSeconds', 'Idle end (seconds)', 20, 1800],
                ['maxQueue', 'Maximum queue length', 1, 200],
              ] as [keyof Settings, string, number, number][]
            ).map(([key, label, min, max]) => (
              <label className="field" key={key}>
                <span>{label}</span>
                <input
                  className="input"
                  type="number"
                  min={min}
                  max={max}
                  value={String(draft[key] ?? settings[key])}
                  onChange={(event) => {
                    draftTouched.current = true;
                    setDraft((current) => ({ ...current, [key]: Number(event.target.value) }));
                  }}
                />
              </label>
            ))}
            <label className="checkbox">
              <input
                type="checkbox"
                checked={Boolean(draft.chatEnabled ?? settings.chatEnabled)}
                onChange={(event) => {
                  draftTouched.current = true;
                  setDraft((current) => ({ ...current, chatEnabled: event.target.checked }));
                }}
              />
              <span>Chat enabled</span>
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={Boolean(draft.desktopModeEnabled ?? settings.desktopModeEnabled)}
                onChange={(event) => {
                  draftTouched.current = true;
                  setDraft((current) => ({ ...current, desktopModeEnabled: event.target.checked }));
                }}
              />
              <span>Allow guests to request Desktop Mode</span>
            </label>
          </div>
          <div className="action-row">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy === 'settings'}
              onClick={() =>
                void run('settings', async () => {
                  const result = await saveSettings(draft);
                  draftTouched.current = false;
                  return { ok: result.ok, message: 'Settings saved.' };
                })
              }
            >
              Save settings
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                draftTouched.current = false;
                setDraft(settings);
              }}
            >
              Discard changes
            </button>
            <span className="admin-note">
              Session {settings.sessionSeconds}s · claim {settings.claimSeconds}s · queue limit {settings.maxQueue}
            </span>
          </div>
        </Card>

        <Card
          title="Chat moderation"
          subtitle={`${settings.chatEnabled ? 'enabled' : 'disabled'} · ${state.mutes.length} muted`}
          actions={
            <div className="action-row">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void run('chat-toggle', () => adminAction('/api/admin/chat/enabled', { enabled: !settings.chatEnabled }))}
              >
                {settings.chatEnabled ? 'Disable chat' : 'Enable chat'}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => { if (window.confirm('Delete every chat message?')) void run('chat-clear', () => adminAction('/api/admin/chat/clear')); }}
              >
                Clear
              </button>
            </div>
          }
        >
          <div className="chat-mod">
            {state.chat.length === 0 && <p className="admin-note">No messages yet.</p>}
            {state.chat.slice(-30).reverse().map((message) => (
              <div key={message.id} className={`chat-mod-row ${message.kind === 'system' ? 'is-system' : ''}`}>
                <span className="chat-mod-name">{message.nickname}</span>
                <span className="chat-mod-text">{message.text}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void run(`del-${message.id}`, () => adminAction('/api/admin/chat/delete', { id: message.id }))}
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
          {state.mutes.length > 0 && (
            <>
              <h3 className="subhead">Muted viewers</h3>
              {state.mutes.map((mute) => (
                <div key={mute.viewerId} className="chat-mod-row">
                  <span className="chat-mod-name">{mute.nickname}</span>
                  <span className="chat-mod-text">muted {relativeAge(mute.at)}</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => void run(`unmute-${mute.viewerId}`, () => adminAction('/api/admin/mute', { viewerId: mute.viewerId, nickname: mute.nickname, muted: false }))}
                  >
                    Unmute
                  </button>
                </div>
              ))}
            </>
          )}
          {queue.waiting.length > 0 && (
            <>
              <h3 className="subhead">Mute a waiting viewer</h3>
              <div className="mute-list">
                {queue.waiting.slice(0, 12).map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => void run(`mute-${entry.id}`, () => adminAction('/api/admin/mute', { entryId: entry.id, nickname: entry.nickname, muted: true }))}
                  >
                    Mute {entry.nickname}
                  </button>
                ))}
              </div>
            </>
          )}
        </Card>

        <Card
          title="Logs"
          subtitle="Last 160 entries from the server ring buffer"
          actions={
            <select className="input compact" value={logLevel} onChange={(event) => setLogLevel(event.target.value as typeof logLevel)}>
              <option value="all">all</option>
              <option value="info">info</option>
              <option value="warn">warn</option>
              <option value="error">error</option>
            </select>
          }
          wide
        >
          <div className="log-view">
            {filteredLogs.length === 0 && <p className="admin-note">No log entries at this level.</p>}
            {filteredLogs.map((entry, index) => (
              <div key={`${entry.at}-${index}`} className={`log-entry lvl-${entry.level}`}>
                <span className="log-time">{clockTime(entry.at)}</span>
                <span className="log-scope">{entry.scope}</span>
                <span className="log-message">{entry.message}</span>
              </div>
            ))}
          </div>
        </Card>

        <Card title="System" subtitle="Host paths and deployment facts">
          <KV
            items={[
              ['Mode', state.system.mode],
              ['Runtime', state.system.nodeVersion],
              ['Host', state.system.hostPlatform],
              ['Public origin', state.system.publicOrigin],
              ['Agent port', String(state.system.agentPort)],
              ['vmrun', state.system.vmrunPath ?? 'not found'],
              ['Data dir', <code key="data">{state.system.dataDir}</code>],
              ['Host addresses', state.system.hostAddresses.join(', ') || 'none'],
            ]}
          />
          <p className="admin-note">
            Agent token files and the admin password live under the data directory with restrictive
            permissions. Never commit them. Set <code>PMD_MODE=live</code> for the real VM.
          </p>
        </Card>
      </div>
    </div>
  );
}
