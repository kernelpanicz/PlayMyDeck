import fs from 'node:fs';
import path from 'node:path';
import { log } from './log';

/**
 * Durable JSON document with atomic writes and debounced persistence.
 *
 * A single shared virtual deck is a single-writer workload, so a JSON document
 * is the system of record: it survives restarts, needs no external service and
 * cannot drift out of sync. The queue, sessions, chat and settings all live
 * here. See docs/ARCHITECTURE.md for why Postgres/Redis are not required.
 */
export class JsonStore<T> {
  private data: T;
  private saveTimer: NodeJS.Timeout | null = null;
  private writing = false;

  constructor(
    private readonly file: string,
    private readonly fallback: () => T,
    private readonly label: string,
  ) {
    this.data = this.load();
  }

  private load(): T {
    try {
      if (!fs.existsSync(this.file)) {
        const initial = this.fallback();
        this.writeNow(initial);
        return initial;
      }
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw) as T;
      return parsed ?? this.fallback();
    } catch (error) {
      const backup = `${this.file}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(this.file, backup);
      } catch {
        /* ignore */
      }
      log.error('store', `${this.label}: unreadable state backed up to ${backup} (${String(error)})`);
      return this.fallback();
    }
  }

  private writeNow(value: T): void {
    if (this.writing) return;
    this.writing = true;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (error) {
      log.error('store', `${this.label}: failed to persist state (${String(error)})`);
    } finally {
      this.writing = false;
    }
  }

  get(): T {
    return this.data;
  }

  set(next: T): void {
    this.data = next;
    this.scheduleSave();
  }

  /** Replaces the document and writes it before returning (durable transitions). */
  setNow(next: T): void {
    this.data = next;
    this.flush();
  }

  update(mutator: (draft: T) => void): T {
    mutator(this.data);
    this.scheduleSave();
    return this.data;
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.writeNow(this.data);
    }, 200);
  }

  flush(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.writeNow(this.data);
  }
}
