// Security headers for what the server sends. The page is one HTML file with its script and styles inline,
// so the content policy names that exact script by hash: anything injected into the page (a name, a chat
// line that slipped past escaping) cannot run, load code from elsewhere, or talk to another server.
import crypto from 'node:crypto';

// on every response
export const BASE_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',          // room links carry the room code: keep it off other sites
};

// the hash source for each inline <script> in the page
export function scriptHashes(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
    if (m[1]) out.push(`'sha256-${crypto.createHash('sha256').update(m[1], 'utf8').digest('base64')}'`);
  }
  return out;
}

// on the page itself. `host` is the request's Host header (for the game socket); anything odd in it is dropped.
export function pageHeaders(hashes: string[], host: string | undefined): Record<string, string> {
  const h = host && /^[a-z0-9.-]+(:\d{1,5})?$/i.test(host) ? host : '';
  const csp = [
    `default-src 'none'`,
    `script-src ${hashes.length ? hashes.join(' ') : `'none'`}`,
    `style-src 'unsafe-inline'`,              // styles are inline, and the HUD sets element styles
    `img-src 'self' data: blob:`,
    `font-src data:`,
    `media-src 'self' blob:`,
    `connect-src 'self' data: blob:${h ? ` ws://${h} wss://${h}` : ''}`,
    `base-uri 'none'`,
    `form-action 'none'`,
    `frame-ancestors 'self'`,
  ].join('; ');
  // FAA_CSP=report: only report what the policy would have refused (a way out if a proxy in front of the
  // server ever rewrites the page and the policy locks the game out)
  const key = process.env.FAA_CSP === 'report' ? 'content-security-policy-report-only' : 'content-security-policy';
  return {
    [key]: csp,
    'x-frame-options': 'SAMEORIGIN',
    'cross-origin-opener-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  };
}
