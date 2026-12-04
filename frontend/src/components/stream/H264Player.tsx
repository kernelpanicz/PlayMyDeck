import { useCallback, useEffect, useRef, useState } from 'react';
import type { StreamInfo } from '@shared/protocol';
import { useDeck } from '../../lib/deck';

function nalUnits(data: Uint8Array): Uint8Array[] {
  const starts: number[] = [];
  for (let index = 0; index + 3 < data.length; index += 1) {
    if (data[index] === 0 && data[index + 1] === 0 && data[index + 2] === 1) {
      starts.push(index + 3);
      index += 2;
    }
  }
  const units: Uint8Array[] = [];
  for (let index = 0; index < starts.length; index += 1) {
    const start = starts[index]!;
    const end = index + 1 < starts.length ? starts[index + 1]! - 3 : data.length;
    if (end > start) units.push(data.subarray(start, end));
  }
  return units;
}

function codecFromSps(sps: Uint8Array): string | null {
  if (sps.length < 4) return null;
  const hex = (value: number): string => value.toString(16).padStart(2, '0');
  return `avc1.${hex(sps[1]!)}${hex(sps[2]!)}${hex(sps[3]!)}`;
}

interface Counters {
  frames: number;
  dropped: number;
  lastFrameAt: number;
  lastReportAt: number;
  lastFrames: number;
  decodeMs: number;
  lastUiAt: number;
}

export function H264Player({ stream }: { stream: StreamInfo }) {
  const { actions, subscribeBinary } = useDeck();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const decoderRef = useRef<VideoDecoder | null>(null);
  const codecRef = useRef<string | null>(null);
  const countersRef = useRef<Counters>({
    frames: 0,
    dropped: 0,
    lastFrameAt: 0,
    lastReportAt: performance.now(),
    lastFrames: 0,
    decodeMs: 0,
    lastUiAt: 0,
  });
  const decodeTimesRef = useRef(new Map<number, number>());
  const [state, setState] = useState<'waiting' | 'live' | 'stalled' | 'error'>('waiting');
  const [error, setError] = useState<string | null>(null);
  const [frameCount, setFrameCount] = useState(0);

  const destroyDecoder = useCallback(() => {
    if (decoderRef.current) {
      try {
        decoderRef.current.close();
      } catch {
        /* ignore */
      }
    }
    decoderRef.current = null;
    codecRef.current = null;
  }, []);

  const configure = useCallback(
    (codec: string): VideoDecoder | null => {
      if (decoderRef.current && codecRef.current === codec) return decoderRef.current;
      if (typeof VideoDecoder === 'undefined') {
        setState('error');
        setError('This browser does not support WebCodecs. Use a recent Chrome or Edge.');
        return null;
      }
      destroyDecoder();
      const decoder = new VideoDecoder({
        output: (frame) => {
          const target = canvasRef.current;
          if (target) {
            if (target.width !== frame.displayWidth || target.height !== frame.displayHeight) {
              target.width = frame.displayWidth;
              target.height = frame.displayHeight;
            }
            target.getContext('2d', { alpha: false })?.drawImage(frame, 0, 0, target.width, target.height);
          }
          const queuedAt = decodeTimesRef.current.get(frame.timestamp);
          if (queuedAt !== undefined) {
            decodeTimesRef.current.delete(frame.timestamp);
            countersRef.current.decodeMs = Math.round(
              countersRef.current.decodeMs * 0.8 + (performance.now() - queuedAt) * 0.2,
            );
          }
          countersRef.current.frames += 1;
          countersRef.current.lastFrameAt = Date.now();
          const now = performance.now();
          if (now - countersRef.current.lastUiAt > 400) {
            countersRef.current.lastUiAt = now;
            setFrameCount(countersRef.current.frames);
          }
          frame.close();
        },
        error: (decoderError) => {
          setState('error');
          setError(decoderError.message || 'The video decoder failed.');
          destroyDecoder();
          actions.requestKeyframe();
        },
      });

      // The relay carries Annex-B access units, not AVCC length-prefixed data.
      const baseConfig = { codec, avc: { format: 'annexb' } } as VideoDecoderConfig;
      try {
        decoder.configure({
          ...baseConfig,
          optimizeForLatency: true,
          hardwareAcceleration: 'prefer-hardware',
        });
      } catch {
        try {
          decoder.configure({
            ...baseConfig,
            optimizeForLatency: true,
            hardwareAcceleration: 'no-preference',
          });
        } catch (retryError) {
          setState('error');
          setError(String(retryError));
          try {
            decoder.close();
          } catch {
            /* ignore */
          }
          return null;
        }
      }
      decoderRef.current = decoder;
      codecRef.current = codec;
      setError(null);
      return decoder;
    },
    [actions, destroyDecoder],
  );

  const handleFrame = useCallback(
    (buffer: ArrayBuffer) => {
      const view = new DataView(buffer);
      if (view.byteLength < 9) return;
      const flags = view.getUint8(0);
      const keyframe = (flags & 1) === 1;
      const pts = view.getUint32(4, false);
      const payload = new Uint8Array(buffer, 8);
      const now = Date.now();

      // A decoder can only start at an IDR frame (the relay replays the current
      // keyframe group on subscribe). Deltas that arrive first are dropped.
      let decoder = decoderRef.current;
      if (!decoder) {
        if (!keyframe) {
          actions.requestKeyframe();
          return;
        }
        const sps = nalUnits(payload).find((unit) => (unit[0]! & 0x1f) === 7);
        if (!sps) return;
        const codec = codecFromSps(sps);
        if (!codec) return;
        decoder = configure(codec);
        if (!decoder) return;
      }

      if (decoder.decodeQueueSize > 10 && !keyframe) {
        countersRef.current.dropped += 1;
        return;
      }
      if (decodeTimesRef.current.size > 120) {
        decodeTimesRef.current.clear();
      }

      try {
        const chunk = new EncodedVideoChunk({
          type: keyframe ? 'key' : 'delta',
          timestamp: pts * 1000,
          data: payload,
        });
        decodeTimesRef.current.set(chunk.timestamp, performance.now());
        decoder.decode(chunk);
        countersRef.current.lastFrameAt = now;
        setState((current) => (current === 'live' ? current : 'live'));
      } catch {
        countersRef.current.dropped += 1;
        destroyDecoder();
        actions.requestKeyframe();
        setState('stalled');
      }
    },
    [actions, configure, destroyDecoder],
  );

  useEffect(() => {
    actions.subscribeVideo();
    actions.requestKeyframe();
    const unsubscribe = subscribeBinary(handleFrame);
    return () => {
      unsubscribe();
      actions.unsubscribeVideo();
      destroyDecoder();
    };
  }, [actions, destroyDecoder, handleFrame, subscribeBinary]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const counters = countersRef.current;
      const now = performance.now();
      const elapsed = Math.max(0.5, (now - counters.lastReportAt) / 1000);
      const fps = Math.min(120, Math.max(0, Math.round((counters.frames - counters.lastFrames) / elapsed)));
      counters.lastFrames = counters.frames;
      counters.lastReportAt = now;
      actions.reportStats(fps, counters.dropped, counters.decodeMs);

      const silentFor = counters.lastFrameAt ? Date.now() - counters.lastFrameAt : Number.POSITIVE_INFINITY;
      if (silentFor > 2500) {
        setState((current) => (current === 'error' ? current : 'stalled'));
        actions.requestKeyframe();
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [actions]);

  return (
    <div className="h264-player">
      <canvas
        ref={canvasRef}
        className="video-canvas"
        width={1280}
        height={800}
        aria-label="Live virtual Steam Deck screen"
      />
      {state !== 'live' && (
        <div className={`player-overlay ${state === 'error' ? 'is-error' : ''}`}>
          <div className="overlay-spinner" aria-hidden="true" />
          <div>
            <strong>
              {state === 'error'
                ? 'Video decoder error'
                : state === 'stalled'
                  ? 'Reconnecting to the stream…'
                  : 'Waiting for the first frame…'}
            </strong>
            <p>
              {error ??
                (stream.codecString
                  ? `${stream.codecString} · ${stream.width}×${stream.height} · ${stream.fps} fps`
                  : 'Waiting for the guest encoder configuration.')}
            </p>
          </div>
        </div>
      )}
      <span className="frame-counter">{frameCount} frames decoded</span>
    </div>
  );
}
