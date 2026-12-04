/**
 * Low-latency MPEG-TS-free H.264 fan-out statistics.
 *
 * One encoder in the guest feeds every browser; this tracks the shared stream
 * (frames in, bitrate, keyframe age) so the UI and dashboard never invent
 * numbers.
 */
import type { StreamStats } from '@shared/protocol';
import { BROWSER_FRAME_HEADER_BYTES } from '@shared/protocol';

export class StreamRelay {
  private windowStart = Date.now();
  private windowFrames = 0;
  private windowBytes = 0;
  private fps = 0;
  private kbps = 0;
  private lastFrameAt = 0;
  private width = 0;
  private height = 0;
  private encoder: string | null = null;
  private totalFrames = 0;

  recordFrame(payload: Buffer, keyframe: boolean): void {
    const now = Date.now();
    this.windowFrames += 1;
    this.windowBytes += payload.length + BROWSER_FRAME_HEADER_BYTES;
    this.lastFrameAt = now;
    this.totalFrames += 1;
    if (keyframe) this.encoder = this.encoder; // keyframes are tracked by the agent link

    const elapsed = now - this.windowStart;
    if (elapsed >= 1000) {
      this.fps = Math.round((this.windowFrames * 1000) / elapsed);
      this.kbps = Math.round((this.windowBytes * 8) / elapsed);
      this.windowStart = now;
      this.windowFrames = 0;
      this.windowBytes = 0;
    }
  }

  setVideo(width: number, height: number, encoder: string | null): void {
    this.width = width;
    this.height = height;
    this.encoder = encoder;
  }

  reset(): void {
    this.fps = 0;
    this.kbps = 0;
    this.lastFrameAt = 0;
    this.windowStart = Date.now();
    this.windowFrames = 0;
    this.windowBytes = 0;
  }

  get frames(): number {
    return this.totalFrames;
  }

  stats(): StreamStats {
    return {
      fps: this.fps,
      kbps: this.kbps,
      width: this.width,
      height: this.height,
      lastFrameAgeMs: this.lastFrameAt ? Date.now() - this.lastFrameAt : null,
      agentDecoder: this.encoder,
    };
  }
}
