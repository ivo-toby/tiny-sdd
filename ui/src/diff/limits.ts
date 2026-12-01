import type { DiffLimits } from './contract.js';

export const DIFF_LIMITS: DiffLimits = {
  maxFiles: 300,
  maxLinesPerFile: 4000,
  maxBytesPerFile: 262_144,
  maxTotalLines: 20_000,
};

/** The most patch.diff text read; the worker itself writes none above this. */
export const MAX_PATCH_BYTES = 33_554_432;
