import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { config } from './config';
import { Fail } from './errors';

/** Google's public keys. Tests put their own keys here. */
export const keys: { signIn: JWTVerifyGetKey; appCheck: JWTVerifyGetKey } = {
  signIn: createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')),
  appCheck: createRemoteJWKSet(new URL('https://firebaseappcheck.googleapis.com/v1/jwks')),
};

const tryAgain = () => new Fail('signed-out', 'Sign-in did not finish. Please try again');

/**
 * Checks a sign-in with Google, or with email and password, and returns who it is. The token must be for this project and only minutes old.
 * The email must be confirmed. Without that, anyone could make a password account with the owner's email.
 */
export async function verifyGoogle(idToken: string): Promise<{ uid: string; email: string; name: string }> {
  const projectId = config.firebase?.projectId;
  if (!projectId) throw new Fail('closed', 'Sign-in is not set up yet');
  const { payload: p } = await jwtVerify(idToken, keys.signIn, {
    algorithms: ['RS256'], issuer: `https://securetoken.google.com/${projectId}`, audience: projectId, clockTolerance: 30, requiredClaims: ['sub', 'exp', 'iat', 'auth_time'],
  }).catch(() => { throw tryAgain(); });
  const age = Date.now() / 1000 - Number(p.auth_time);
  const provider = (p.firebase as { sign_in_provider?: string } | undefined)?.sign_in_provider;
  if (!p.sub || typeof p.email !== 'string' || p.email_verified !== true || !['google.com', 'password'].includes(provider ?? '') || !(age < 300 && age > -60)) throw tryAgain();
  return { uid: p.sub, email: p.email, name: typeof p.name === 'string' ? p.name : '' };
}

/** Proof that a request comes from our own app, not a script. Does nothing until App Check is set up. */
export async function requireAppCheck(req: Request): Promise<void> {
  if (!config.appCheckKey) return;
  const refuse = () => new Fail('not-allowed', 'We could not check this app. Reload the page and try again');
  const web = config.firebase;
  const token = req.headers.get('x-app-check');
  if (!token || !web?.messagingSenderId) throw refuse();
  const { payload } = await jwtVerify(token, keys.appCheck, {
    algorithms: ['RS256'], issuer: `https://firebaseappcheck.googleapis.com/${web.messagingSenderId}`, audience: `projects/${web.messagingSenderId}`, requiredClaims: ['sub', 'exp'],
  }).catch(() => { throw refuse(); });
  if (web.appId && payload.sub !== web.appId) throw refuse();
}
