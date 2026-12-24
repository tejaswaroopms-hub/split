/**
 * What goes online: Vercel's "Build Output API" (https://vercel.com/docs/build-output-api).
 * We make the finished files ourselves, so what is tested on this computer is exactly what Vercel serves.
 */
export const HEADERS: { src: string; headers: Record<string, string> }[] = [
  {
    "src": "^/.*$",
    "headers": {
      "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer"
    }
  },
  {
    "src": "^/(?!api/).*$",
    "headers": {
      "Content-Security-Policy": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://apis.google.com https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.googleusercontent.com; font-src 'self' data:; connect-src 'self' data: blob: https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://content-firebaseappcheck.googleapis.com https://firebaseinstallations.googleapis.com https://fcmregistrations.googleapis.com https://people.googleapis.com https://apis.google.com https://www.google.com/recaptcha/ https://*.googleusercontent.com; frame-src https://*.firebaseapp.com https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests",
      "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
      "Permissions-Policy": "camera=(self), microphone=(), geolocation=(), payment=(), usb=(), publickey-credentials-get=(self), publickey-credentials-create=(self)"
    }
  },
  {
    "src": "^/assets/.*$",
    "headers": {
      "Cache-Control": "public, max-age=31536000, immutable"
    }
  },
  {
    "src": "^/ocr/.*$",
    "headers": {
      "Cache-Control": "public, max-age=2592000"
    }
  },
  {
    "src": "^/sw\\.js$",
    "headers": {
      "Cache-Control": "no-cache"
    }
  }
];

/** One address for the server, one for files. The nightly job runs at 2 am in India. */
export const OUTPUT = {
  version: 3,
  routes: [
    ...HEADERS.map(h => ({ ...h, continue: true })),
    { src: '^/api/(.*)$', dest: '/api/index?__path=$1' },
    { handle: 'filesystem' },
  ],
  crons: [{ path: '/api/jobs/nightly', schedule: '30 20 * * *' }],
};
/** Next to the database in Singapore, so a save is quick. */
export const FUNCTION = { runtime: 'nodejs24.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, supportsResponseStreaming: true, regions: ['sin1'], maxDuration: 30 };
