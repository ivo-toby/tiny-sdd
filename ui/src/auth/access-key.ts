import { createHash, timingSafeEqual } from 'node:crypto';

function digest(text: string): Buffer {
  return createHash('sha256').update(text, 'utf8').digest();
}

/** Hashes both sides first, so the comparison is over equal-length buffers whatever the input length. */
export function createKeyMatcher(accessKey: string): (candidate: string) => boolean {
  const expected = digest(accessKey);
  return (candidate) => timingSafeEqual(expected, digest(candidate));
}
