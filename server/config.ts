/** Every setting the server reads. Secrets live only in Vercel's environment settings. */
const e = process.env;
const onVercel = !!e.VERCEL;

export const config = {
  onVercel,
  get databaseUrl() {
    if (!e.DATABASE_URL) throw new Error('DATABASE_URL is not set');
    return e.DATABASE_URL;
  },
  /** Comma separated emails of the product owner. Always allowed to sign in. */
  get ownerEmails() { return (e.OWNER_EMAILS ?? '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean); },
  get privacyContact() { return e.PRIVACY_CONTACT?.trim() || null; },
  /** JSON from Firebase project settings. Public by design. */
  get firebase(): Record<string, string> | null { return e.FIREBASE_WEB_CONFIG ? JSON.parse(e.FIREBASE_WEB_CONFIG) : null; },
  get vapidKey() { return e.FIREBASE_VAPID_KEY || undefined; },
  /** Service account JSON, used only to send alerts. Secret. */
  get firebaseServiceAccount(): { client_email: string; private_key: string; project_id: string } | null {
    return e.FIREBASE_SERVICE_ACCOUNT ? JSON.parse(e.FIREBASE_SERVICE_ACCOUNT) : null;
  },
  get appCheckKey() { return e.APP_CHECK_SITE_KEY || undefined; },
  get cronSecret() { return e.CRON_SECRET || null; },
  get blobToken() { return e.BLOB_READ_WRITE_TOKEN || null; },
  /** Test sign-in works only on this computer and refuses to exist on Vercel. */
  get testSignIn() { return e.SPLIT_TEST_AUTH === '1' && !onVercel; },
  /** Where receipt images go when there is no Vercel Blob store. */
  get localFiles() { return e.SPLIT_LOCAL_FILES ?? '.local/files'; },
  get maxPeople() { return 100; },
};
