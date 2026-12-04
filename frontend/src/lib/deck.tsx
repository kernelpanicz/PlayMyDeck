import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  ChatMessage,
  ClientMessage,
  InputEvent,
  NotifyKind,
  ServerMessage,
  Snapshot,
  StreamInfo,
} from '@shared/protocol';
import { playTone, showNotification } from './notifications';
import { loadInputSettings } from './settings';

export interface Toast {
  id: string;
  level: 'info' | 'success' | 'warn' | 'error';
  title?: string;
  message: string;
}

interface TickInfo {
  serverTime: number;
  endsAt: number | null;
  claimDeadline: number | null;
  viewers: number;
}

interface DeckContextValue {
  snapshot: Snapshot | null;
  streamInfo: StreamInfo | null;
  chat: ChatMessage[];
  connected: boolean;
  tick: TickInfo | null;
  rtt: number | null;
  toasts: Toast[];
  nickname: string;
  setNickname: (value: string) => void;
  offset: number;
  actions: {
    join: (nickname: string) => void;
    leave: () => void;
    claim: () => void;
    sendChat: (text: string) => void;
    saveNickname: (nickname: string) => void;
    subscribeVideo: () => void;
    unsubscribeVideo: () => void;
    requestKeyframe: () => void;
    releaseInput: () => void;
    sendInput: (events: InputEvent[]) => void;
    reportStats: (fps: number, droppedFrames: number, decodeMs: number) => void;
    addToast: (level: Toast['level'], message: string, title?: string) => void;
    dismissToast: (id: string) => void;
  };
  subscribeBinary: (listener: (buffer: ArrayBuffer) => void) => () => void;
}

const DeckContext = createContext<DeckContextValue | null>(null);

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return Math.random().toString(36).slice(2);
  }
}

function wsUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

export function DeckProvider({ children }: { children: React.ReactNode }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [streamInfo, setStreamInfo] = useState<StreamInfo | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [connected, setConnected] = useState(false);
  const [tick, setTick] = useState<TickInfo | null>(null);
  const [rtt, setRtt] = useState<number | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [nickname, setNicknameState] = useState<string>(() => {
    try {
      return localStorage.getItem('pmd.nickname') ?? '';
    } catch {
      return '';
    }
  });

  const nicknameRef = useRef(nickname);
  nicknameRef.current = nickname;
  const socketRef = useRef<WebSocket | null>(null);
  const keyframeRef = useRef(0);
  const retryRef = useRef(0);
  const stoppedRef = useRef(false);
  const wantsVideoRef = useRef(false);
  const binaryListeners = useRef(new Set<(buffer: ArrayBuffer) => void>());
  const toastTimers = useRef(new Map<string, number>());
  const settingsRef = useRef(loadInputSettings());

  const sendRaw = useCallback((message: ClientMessage): boolean => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }, []);

  const addToast = useCallback((level: Toast['level'], message: string, title?: string) => {
    const id = newId();
    setToasts((current) => [...current.slice(-3), { id, level, message, title }]);
    const timer = window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id));
      toastTimers.current.delete(id);
    }, 6500);
    toastTimers.current.set(id, timer);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
    const timer = toastTimers.current.get(id);
    if (timer) window.clearTimeout(timer);
    toastTimers.current.delete(id);
  }, []);

  const soundFor = useCallback((kind: NotifyKind): 'positive' | 'warn' | 'end' | null => {
    switch (kind) {
      case 'turn_start':
      case 'turn_next':
      case 'session_claimed':
        return 'positive';
      case 'session_warning':
      case 'inactivity':
        return 'warn';
      case 'session_end':
      case 'admin_kick':
        return 'end';
      default:
        return null;
    }
  }, []);

  useEffect(() => {
    stoppedRef.current = false;
    settingsRef.current = loadInputSettings();

    const connect = (): void => {
      if (stoppedRef.current) return;
      let socket: WebSocket;
      try {
        socket = new WebSocket(wsUrl());
      } catch {
        scheduleReconnect();
        return;
      }
      socket.binaryType = 'arraybuffer';
      socketRef.current = socket;

      socket.onopen = () => {
        if (stoppedRef.current) {
          socket.close();
          return;
        }
        retryRef.current = 0;
        setConnected(true);
        if (nicknameRef.current) {
          sendRaw({ type: 'profile.nickname', nickname: nicknameRef.current });
        }
        if (wantsVideoRef.current) sendRaw({ type: 'stream.subscribe' });
      };

      socket.onmessage = (event) => {
        if (typeof event.data !== 'string') {
          for (const listener of binaryListeners.current) listener(event.data as ArrayBuffer);
          return;
        }
        let message: ServerMessage;
        try {
          message = JSON.parse(event.data) as ServerMessage;
        } catch {
          return;
        }
        switch (message.type) {
          case 'snapshot': {
            setSnapshot(message.snapshot);
            setStreamInfo(message.snapshot.stream);
            setChat(message.snapshot.chat);
            break;
          }
          case 'stream.info': {
            setStreamInfo(message.stream);
            setSnapshot((current) => (current ? { ...current, stream: message.stream } : current));
            break;
          }
          case 'tick': {
            setTick({
              serverTime: message.serverTime,
              endsAt: message.endsAt,
              claimDeadline: message.claimDeadline,
              viewers: message.viewers,
            });
            break;
          }
          case 'chat.message': {
            setChat((current) => {
              if (current.some((entry) => entry.id === message.message.id)) return current;
              return [...current.slice(-140), message.message];
            });
            break;
          }
          case 'chat.deleted': {
            setChat((current) => current.filter((entry) => entry.id !== message.id));
            break;
          }
          case 'notify': {
            const tone = soundFor(message.kind);
            const settings = settingsRef.current;
            if (tone && settings.notifySound) playTone(tone);
            const titles: Partial<Record<NotifyKind, string>> = {
              turn_next: "You're next",
              turn_start: 'Your turn',
              session_claimed: 'Controller unlocked',
              session_end: 'Turn ended',
              session_warning: 'Heads up',
              inactivity: 'Still there?',
              admin_kick: 'Removed by admin',
            };
            addToast(
              message.kind === 'session_end' ? 'warn' : 'success',
              message.message,
              titles[message.kind],
            );
            if (settings.notifyQueue) {
              showNotification(titles[message.kind] ?? 'PlayMyDeck', message.message, message.kind);
            }
            break;
          }
          case 'notice': {
            addToast(
              message.level === 'error' ? 'error' : message.level === 'warn' ? 'warn' : 'info',
              message.message,
            );
            break;
          }
          case 'error': {
            addToast('error', message.message);
            break;
          }
          case 'pong': {
            setRtt(Math.max(0, Date.now() - message.t));
            break;
          }
          default:
            break;
        }
      };

      socket.onclose = () => {
        setConnected(false);
        if (socketRef.current === socket) socketRef.current = null;
        scheduleReconnect();
      };
      socket.onerror = () => {
        try {
          socket.close();
        } catch {
          /* ignore */
        }
      };
    };

    const scheduleReconnect = (): void => {
      if (stoppedRef.current) return;
      retryRef.current = Math.min(retryRef.current + 1, 12);
      const delay = Math.min(8000, 400 * 1.7 ** retryRef.current) + Math.random() * 250;
      window.setTimeout(() => {
        if (!stoppedRef.current) connect();
      }, delay);
    };

    connect();

    const pingTimer = window.setInterval(() => {
      sendRaw({ type: 'ping', t: Date.now() });
    }, 5000);

    const onVisible = (): void => {
      if (document.visibilityState === 'visible' && !socketRef.current) connect();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      stoppedRef.current = true;
      window.clearInterval(pingTimer);
      document.removeEventListener('visibilitychange', onVisible);
      for (const timer of toastTimers.current.values()) window.clearTimeout(timer);
      toastTimers.current.clear();
      try {
        socketRef.current?.close();
      } catch {
        /* ignore */
      }
      socketRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addToast, sendRaw, soundFor]);

  const offset = snapshot ? snapshot.server.serverTime - Date.now() : 0;

  const setNickname = useCallback((value: string) => {
    setNicknameState(value);
    try {
      localStorage.setItem('pmd.nickname', value);
    } catch {
      /* ignore */
    }
  }, []);

  const actions = useMemo(
    () => ({
      join: (value: string) => {
        setNickname(value);
        sendRaw({ type: 'queue.join', nickname: value });
      },
      leave: () => sendRaw({ type: 'queue.leave' }),
      claim: () => sendRaw({ type: 'session.claim' }),
      sendChat: (text: string) => sendRaw({ type: 'chat.send', text }),
      saveNickname: (value: string) => {
        setNickname(value);
        if (value.trim().length >= 2) sendRaw({ type: 'profile.nickname', nickname: value });
      },
      subscribeVideo: () => {
        wantsVideoRef.current = true;
        sendRaw({ type: 'stream.subscribe' });
      },
      unsubscribeVideo: () => {
        wantsVideoRef.current = false;
        sendRaw({ type: 'stream.unsubscribe' });
      },
      requestKeyframe: () => {
        const now = Date.now();
        if (now - keyframeRef.current < 2000) return;
        keyframeRef.current = now;
        sendRaw({ type: 'stream.request-keyframe' });
      },
      releaseInput: () => sendRaw({ type: 'input.release' }),
      sendInput: (events: InputEvent[]) => {
        if (events.length > 0) sendRaw({ type: 'input', events });
      },
      reportStats: (fps: number, droppedFrames: number, decodeMs: number) =>
        sendRaw({ type: 'stream.stats', fps, droppedFrames, decodeMs }),
      addToast,
      dismissToast,
    }),
    [addToast, dismissToast, sendRaw, setNickname],
  );

  const subscribeBinary = useCallback((listener: (buffer: ArrayBuffer) => void) => {
    binaryListeners.current.add(listener);
    return () => {
      binaryListeners.current.delete(listener);
    };
  }, []);

  const value = useMemo<DeckContextValue>(
    () => ({
      snapshot,
      streamInfo,
      chat,
      connected,
      tick,
      rtt,
      toasts,
      nickname,
      setNickname,
      offset,
      actions,
      subscribeBinary,
    }),
    [snapshot, streamInfo, chat, connected, tick, rtt, toasts, nickname, setNickname, offset, actions, subscribeBinary],
  );

  return <DeckContext.Provider value={value}>{children}</DeckContext.Provider>;
}

export function useDeck(): DeckContextValue {
  const context = useContext(DeckContext);
  if (!context) throw new Error('useDeck must be used inside DeckProvider');
  return context;
}

export function useServerNow(): () => number {
  const { offset } = useDeck();
  return useCallback(() => Date.now() + offset, [offset]);
}
