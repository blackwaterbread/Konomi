import { describe, expect, test } from "bun:test";
import {
  computeAllPairs,
  type AllPairsInput,
} from "../../src/core/lib/konomi-image";
import { computeAllPairsOffThread } from "../../src/core/lib/similarity-pairs";
import {
  CONFLICT_PENALTY_WEIGHT,
  getThresholdConfig,
  HYBRID_PHASH_WEIGHT,
  HYBRID_TEXT_WEIGHT,
  UI_THRESHOLD_MAX,
} from "../../src/core/lib/similarity";

// The real similarity worker; vitest cannot start a TypeScript worker, so the
// backend suite computes the pairs on its own thread instead.

const VOCAB = 500;

/** `count` images with 10–30 tags each; every tenth one near-duplicates the one before. */
function buildInput(count: number): AllPairsInput {
  let seed = 7;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const tags: number[] = [];
  const offsets = [0];
  const hashes: string[] = [];
  let previous: number[] = [];
  for (let i = 0; i < count; i++) {
    let own: number[];
    if (i % 10 === 9) {
      own = previous.slice(0, Math.max(5, previous.length - 3));
      hashes.push(hashes[i - 1]);
    } else {
      const picked = new Set<number>();
      const n = 10 + Math.floor(rand() * 21);
      while (picked.size < n) picked.add(Math.floor(rand() * rand() * VOCAB));
      own = [...picked];
      hashes.push(
        Array.from({ length: 16 }, () =>
          Math.floor(rand() * 16).toString(16),
        ).join(""),
      );
    }
    previous = own;
    tags.push(...own);
    offsets.push(tags.length);
  }
  const tokenWeights = Float64Array.from(
    { length: VOCAB },
    (_, i) => 1 + (i % 7) / 3,
  );
  const weights = Float64Array.from({ length: count }, (_, i) => {
    let sum = 0;
    for (let k = offsets[i]; k < offsets[i + 1]; k++)
      sum += tokenWeights[tags[k]];
    return sum;
  });
  const config = getThresholdConfig(UI_THRESHOLD_MAX);
  const emptyOffsets = new Int32Array(count + 1);
  return {
    imageIds: Int32Array.from({ length: count }, (_, i) => i + 1),
    pHashHex: hashes,
    promptData: Uint32Array.from(tags),
    promptOffsets: Int32Array.from(offsets),
    charData: new Uint32Array(0),
    charOffsets: emptyOffsets,
    negData: new Uint32Array(0),
    negOffsets: emptyOffsets,
    posData: Uint32Array.from(tags),
    posOffsets: Int32Array.from(offsets),
    promptWts: weights,
    charWts: new Float64Array(count),
    negWts: new Float64Array(count),
    posWts: weights,
    hasPrompt: new Uint8Array(count).fill(1),
    hasChar: new Uint8Array(count),
    tokenWeights,
    uiThresholdMax: UI_THRESHOLD_MAX,
    textThreshold: config.textLinkThreshold,
    hybridThreshold: config.hybridLinkThreshold,
    hybridPHashWeight: HYBRID_PHASH_WEIGHT,
    hybridTextWeight: HYBRID_TEXT_WEIGHT,
    conflictPenaltyWeight: CONFLICT_PENALTY_WEIGHT,
  };
}

const nativeMissing = computeAllPairs(buildInput(2)) === null;

describe.skipIf(nativeMissing)("computeAllPairsOffThread", () => {
  test("returns what computeAllPairs returns on the calling thread", async () => {
    const input = buildInput(300);
    const expected = computeAllPairs(input)!;

    const actual = await computeAllPairsOffThread(input);

    expect(expected.imageAIds.length).toBeGreaterThan(0);
    expect(actual).toEqual(expected);
  });

  test("keeps the calling thread free while it computes", async () => {
    const input = buildInput(3000);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 20);
    const started = performance.now();

    const result = await computeAllPairsOffThread(input);

    const elapsed = performance.now() - started;
    clearInterval(timer);
    expect(result?.imageAIds.length).toBeGreaterThan(0);
    // On the calling thread no timer could fire until the call returned.
    expect(ticks).toBeGreaterThanOrEqual(Math.floor(elapsed / 20 / 2));
    expect(ticks).toBeGreaterThan(5);
  });

  test("stops at once when cancelled mid-computation", async () => {
    const signal = { cancelled: false };
    setTimeout(() => (signal.cancelled = true), 50);
    const started = performance.now();

    const result = await computeAllPairsOffThread(buildInput(3000), signal);

    expect(result).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("does not start when already cancelled", async () => {
    const result = await computeAllPairsOffThread(buildInput(3000), {
      cancelled: true,
    });

    expect(result).toBeNull();
  });
});
