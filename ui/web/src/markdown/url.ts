const SCHEME_END = /[:/?#]/u;
const INVISIBLE = /[\p{Cc}\s]/gu;

function isPlainTarget(target: string): boolean {
  return target !== '' && !target.startsWith('//') && !target.includes('\\');
}

/** False for any `scheme:` other than http and https. */
function schemeAllowed(target: string): boolean {
  const stop = target.search(SCHEME_END);
  if (stop === -1 || target[stop] !== ':') {
    return true;
  }
  const scheme = target.slice(0, stop).toLowerCase();
  return scheme === 'http' || scheme === 'https';
}

/** `http:`, `https:` and relative paths only. Everything else (`javascript:`, `data:`, `//host`, …) is refused. */
export function safeHref(raw: string): string | null {
  const clean = raw.replaceAll(INVISIBLE, '');
  return isPlainTarget(clean) && schemeAllowed(clean) ? clean : null;
}
