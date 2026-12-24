import { initializeApp, getApps, getApp, cert } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';

function resolveProjectId(): string | undefined {
  return (
    process.env['FIREBASE_PROJECT_ID'] ||
    process.env['VITE_FIREBASE_PROJECT_ID'] ||
    process.env['GOOGLE_CLOUD_PROJECT'] ||
    process.env['GCLOUD_PROJECT'] ||
    undefined
  );
}

let cachedAuth: Auth | null = null;

function ensureAdminAuth(): Auth {
  if (cachedAuth) return cachedAuth;

  const projectId = resolveProjectId();
  const serviceAccountJson = process.env['FIREBASE_SERVICE_ACCOUNT_KEY'];

  const adminApp = getApps().length
    ? getApp()
    : serviceAccountJson
      ? initializeApp({
          credential: cert(JSON.parse(serviceAccountJson)),
          ...(projectId ? { projectId } : {}),
        })
      : projectId
        ? initializeApp({ projectId })
        : (() => {
            throw new Error(
              'Firebase Admin is not configured. Set FIREBASE_PROJECT_ID (and optionally FIREBASE_SERVICE_ACCOUNT_KEY or GOOGLE_APPLICATION_CREDENTIALS) in the server environment.',
            );
          })();

  cachedAuth = getAuth(adminApp);
  return cachedAuth;
}

export const adminAuth = {
  verifyIdToken: (...args: Parameters<Auth['verifyIdToken']>) =>
    ensureAdminAuth().verifyIdToken(...args),
};
