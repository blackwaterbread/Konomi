import { parentPort } from "worker_threads";
import { computeAllPairs, type AllPairsInput } from "@core/lib/konomi-image";

// One task per thread: similarity-pairs spawns this worker for a single
// computeAllPairs call and terminates it after the reply.
parentPort!.once("message", (input: AllPairsInput) => {
  try {
    parentPort!.postMessage({ ok: true, result: computeAllPairs(input) });
  } catch (err) {
    parentPort!.postMessage({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});
