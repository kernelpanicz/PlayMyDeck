import { useEffect, useRef, useState } from 'react';
import { useDeck } from '../lib/deck';
import { clockTime } from '../lib/format';

export function ChatPanel() {
  const { snapshot, chat, actions, nickname } = useDeck();
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const [stickToBottom, setStickToBottom] = useState(true);

  useEffect(() => {
    if (!stickToBottom) return;
    const element = listRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [chat, stickToBottom]);

  const disabled = !snapshot?.settings.chatEnabled || Boolean(snapshot?.you.muted);
  const canSend = !disabled && draft.trim().length > 0 && draft.trim().length <= 400;

  const send = (): void => {
    const text = draft.trim();
    if (!text || disabled) return;
    actions.sendChat(text);
    setDraft('');
  };

  return (
    <section className="panel chat-panel" aria-label="Live chat">
      <header className="panel-head">
        <h2>Live chat</h2>
        <span className="panel-meta">
          {snapshot?.settings.chatEnabled ? `${snapshot.server.viewers} watching` : 'disabled'}
        </span>
      </header>

      {!snapshot?.settings.chatEnabled && (
        <div className="inline-alert warn">
          <strong>Chat is disabled.</strong>
          <span>An administrator turned chat off. You can still watch.</span>
        </div>
      )}
      {snapshot?.you.muted && (
        <div className="inline-alert bad">
          <strong>You are muted.</strong>
          <span>A moderator muted you. Watching still works.</span>
        </div>
      )}

      <div
        className="chat-list"
        ref={listRef}
        onScroll={(event) => {
          const element = event.currentTarget;
          setStickToBottom(element.scrollHeight - element.scrollTop - element.clientHeight < 48);
        }}
      >
        {chat.length === 0 && <p className="chat-empty">No messages yet. Say hi when you join.</p>}
        {chat.map((message) => (
          <article
            key={message.id}
            className={`chat-message ${message.kind === 'system' ? 'is-system' : ''} ${
              nickname && message.nickname === nickname && message.kind === 'viewer' ? 'is-you' : ''
            }`}
          >
            <div className="chat-meta">
              <span className="chat-name">{message.nickname}</span>
              <time dateTime={new Date(message.at).toISOString()}>{clockTime(message.at)}</time>
            </div>
            <p>{message.text}</p>
          </article>
        ))}
      </div>

      <form
        className="chat-compose"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <input
          className="input"
          placeholder={disabled ? 'Chat unavailable' : nickname ? 'Message the room…' : 'Set a nickname first'}
          value={draft}
          maxLength={400}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          aria-label="Chat message"
        />
        <button type="submit" className="btn btn-primary" disabled={!canSend}>
          Send
        </button>
      </form>
      <p className="chat-fineprint">
        1 message per 1.2s · be kind · moderators can mute and delete
      </p>
    </section>
  );
}
