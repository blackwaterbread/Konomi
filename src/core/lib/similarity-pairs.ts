import path from "path";
import { Worker } from "worker_threads";
import {
  computeAllPairs,
  type AllPairsInput,
  type AllPairsResult,
} from "@core/lib/konomi-image";
import type { CancelToken } from "@core/lib/scanner";
import { createLogger } from "@core/lib/logger";

const log = createLogger("similarity-pairs");

const WORKER_PATH = path.join(__dirname, "similarity.worker.js");
const CANCEL_POLL_MS = 200;

type WorkerReply =
  | { ok: true; result: AllPairsResult | null }
  | { ok: false; error: string };

/**
 * Runs the native computeAllPairs in a worker thread. On a large library it
 * takes tens of seconds (about 20 s for 20,000 images), and on the calling
 * thread that stalls everything else: every HTTP and WebSocket request on
 * konomi-server, every IPC request in Electron's utility process.
 *
 * Resolves like computeAllPairs (null when the native addon is unavailable),
 * or null once `signal` is cancelled — the worker is terminated then, so the
 * caller checks the signal before reading null as "no addon". A worker that
 * cannot run (fails to start, exits without a reply) falls back to computing
 * on the calling thread; an error thrown by the computation itself rejects.
 */
export function computeAllPairsOffThread(
  input: AllPairsInput,
  signal?: CancelToken,
): Promise<AllPairsResult | null> {
  if (signal?.cancelled) return Promise.resolve(null);

  return new Promise((resolve, reject) => {
    let settled = false;
    let worker: Worker | null = null;
    let cancelPoll: ReturnType<typeof setInterval> | null = null;

    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      if (cancelPoll) clearInterval(cancelPoll);
      void worker?.terminate();
      finish();
    };
    const fallBack = (reason: unknown) =>
      settle(() => {
        log.warn("Similarity worker unavailable; computing on this thread", {
          error: String(reason),
        });
        try {
          resolve(computeAllPairs(input));
        } catch (err) {
          reject(err);
        }
      });

    try {
      worker = new Worker(WORKER_PATH);
    } catch (err) {
      fallBack(err);
      return;
    }
    worker.on("message", (reply: WorkerReply) =>
      settle(() =>
        reply.ok ? resolve(reply.result) : reject(new Error(reply.error)),
      ),
    );
    worker.on("error", (err) => fallBack(err));
    worker.on("exit", (code) =>
      fallBack(new Error(`exited with code ${code} before replying`)),
    );
    if (signal) {
      cancelPoll = setInterval(() => {
        if (signal.cancelled) settle(() => resolve(null));
      }, CANCEL_POLL_MS);
    }
    // Cloned, not transferred: the input stays usable for the fallback.
    worker.postMessage(input);
  });
}
