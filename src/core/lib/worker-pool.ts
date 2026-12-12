import os from "os";
import { Worker } from "worker_threads";

/**
 * Worker count for the metadata and pHash pools: `KONOMI_WORKER_THREADS` when
 * it is a positive integer, otherwise max(4, min(availableParallelism - 1, 8)).
 * A low-power NAS can lower it to spend less CPU and memory per scan.
 */
export function defaultPoolSize(): number {
  const raw = (process.env.KONOMI_WORKER_THREADS ?? "").trim();
  if (/^\d+$/.test(raw) && Number(raw) > 0) return Number(raw);
  return Math.max(4, Math.min(os.availableParallelism() - 1, 8));
}

// ---------------------------------------------------------------------------
// Generic worker pool — runs file-processing tasks across worker threads.
//
// Workers receive `{ id, filePath }` messages and must reply with an object
// containing `id` plus an arbitrary result field.  The `extractResult`
// callback pulls the typed result from each reply.
// ---------------------------------------------------------------------------

export type WorkerPoolOptions<T> = {
  /** Maximum number of worker threads */
  size: number;
  /** Absolute path to the worker JS file */
  workerPath: string;
  /**
   * When true, all workers are spawned immediately in the constructor; one
   * that dies is replaced when work next arrives.
   * When false (default), workers are created lazily as tasks arrive.
   */
  eager?: boolean;
  /**
   * If set and > 0, idle workers are terminated after this many ms of
   * inactivity and re-created on the next `run()` call.  Ignored when
   * `eager` is true.
   */
  idleTimeoutMs?: number;
  /** Extract the typed result from the raw worker message object */
  extractResult: (msg: Record<string, unknown>) => T;
};

export class WorkerPool<T> {
  private idle: Worker[] = [];
  private queue: Array<{
    filePath: string;
    resolve: (r: T) => void;
  }> = [];
  private callbacks = new Map<number, (r: T) => void>();
  private workerTask = new Map<Worker, number>();
  private seq = 0;
  private activeCount = 0;

  private readonly maxSize: number;
  private readonly workerPath: string;
  private readonly isEager: boolean;
  private readonly idleTimeoutMs: number;
  private readonly extractResult: (msg: Record<string, unknown>) => T;
  private readonly nullResult: T;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: WorkerPoolOptions<T>) {
    this.maxSize = options.size;
    this.workerPath = options.workerPath;
    this.isEager = options.eager ?? false;
    this.idleTimeoutMs = this.isEager ? 0 : (options.idleTimeoutMs ?? 0);
    this.extractResult = options.extractResult;
    // Pre-compute the "failure" result so error handlers don't need the extractor
    this.nullResult = options.extractResult({});

    if (this.isEager) {
      for (let i = 0; i < this.maxSize; i++) this.addWorker();
    }
  }

  private ensureWorkers(): void {
    const total = this.idle.length + this.activeCount;
    const needed = Math.min(this.maxSize, this.queue.length) - total;
    for (let i = 0; i < needed; i++) this.addWorker();
  }

  private addWorker(): void {
    const w = new Worker(this.workerPath);
    w.on("message", (msg: Record<string, unknown>) => {
      const id = msg.id as number;
      // A reply for a task this worker no longer holds — it was already
      // settled when the worker was dropped — must not return it to `idle`.
      if (this.workerTask.get(w) !== id) return;
      this.activeCount--;
      this.workerTask.delete(w);
      this.callbacks.get(id)?.(this.extractResult(msg));
      this.callbacks.delete(id);
      this.dispatch(w);
    });
    // A thread can also stop without an `error` (`process.exit` inside it).
    // `error` is followed by `exit`; the second one finds nothing to remove.
    w.on("error", () => this.removeWorker(w));
    w.on("exit", () => this.removeWorker(w));
    this.idle.push(w);
    this.flush();
  }

  /**
   * Drops a worker that died, busy or idle — one that fails to boot dies
   * before it ever had a task, still sitting in `idle`. A worker the pool
   * retired itself is already in neither list.
   */
  private removeWorker(w: Worker): void {
    const idleIndex = this.idle.indexOf(w);
    const id = this.workerTask.get(w);
    if (idleIndex === -1 && id === undefined) return;
    if (idleIndex !== -1) this.idle.splice(idleIndex, 1);
    if (id !== undefined) {
      this.activeCount--;
      this.workerTask.delete(w);
      this.callbacks.get(id)?.(this.nullResult);
      this.callbacks.delete(id);
    }
    w.terminate().catch(() => {});
    if (this.queue.length > 0) {
      this.addWorker();
      this.flush();
    }
  }

  private dispatch(w: Worker): void {
    const next = this.queue.shift();
    if (!next) {
      this.idle.push(w);
      this.scheduleIdleShutdown();
      return;
    }
    this.cancelIdleShutdown();
    const id = this.seq++;
    this.callbacks.set(id, next.resolve);
    this.workerTask.set(w, id);
    this.activeCount++;
    w.postMessage({ id, filePath: next.filePath });
  }

  private flush(): void {
    while (this.queue.length > 0 && this.idle.length > 0) {
      this.dispatch(this.idle.shift()!);
    }
  }

  private scheduleIdleShutdown(): void {
    if (this.idleTimeoutMs <= 0) return;
    if (this.activeCount > 0 || this.idleTimer) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.activeCount > 0) return;
      for (const w of this.idle) w.terminate().catch(() => {});
      this.idle.length = 0;
    }, this.idleTimeoutMs);
  }

  private cancelIdleShutdown(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  run(filePath: string): Promise<T> {
    return new Promise((resolve) => {
      this.queue.push({ filePath, resolve });
      this.cancelIdleShutdown();
      // An eager pool is full unless workers died, so this only replaces them.
      this.ensureWorkers();
      this.flush();
    });
  }

  /**
   * Terminate all workers and resolve pending tasks with the null result.
   * Used during process shutdown so worker threads exit cleanly instead of
   * being torn down by the event loop.
   */
  async shutdown(): Promise<void> {
    this.cancelIdleShutdown();
    const queued = this.queue.splice(0);
    for (const task of queued) task.resolve(this.nullResult);
    for (const [, cb] of this.callbacks) cb(this.nullResult);
    this.callbacks.clear();
    const allWorkers = new Set<Worker>(this.idle);
    for (const w of this.workerTask.keys()) allWorkers.add(w);
    this.idle.length = 0;
    this.workerTask.clear();
    this.activeCount = 0;
    await Promise.all(
      Array.from(allWorkers, (w) => w.terminate().catch(() => {})),
    );
  }
}
