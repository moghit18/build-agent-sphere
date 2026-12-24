import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type Auth,
} from 'firebase/auth';

const env = import.meta.env ?? {};

const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
  appId: env.VITE_FIREBASE_APP_ID as string | undefined,
  measurementId: env.VITE_FIREBASE_MEASUREMENT_ID as string | undefined,
};

const REQUIRED_KEYS: Array<keyof typeof firebaseConfig> = [
  'apiKey',
  'authDomain',
  'projectId',
  'appId',
];

export const missingFirebaseEnvVars: string[] = REQUIRED_KEYS.filter(
  (key) => !firebaseConfig[key]?.trim(),
).map((key) => {
  switch (key) {
    case 'apiKey':
      return 'VITE_FIREBASE_API_KEY';
    case 'authDomain':
      return 'VITE_FIREBASE_AUTH_DOMAIN';
    case 'projectId':
      return 'VITE_FIREBASE_PROJECT_ID';
    case 'appId':
      return 'VITE_FIREBASE_APP_ID';
    default:
      return String(key);
  }
});

export const isFirebaseConfigured = missingFirebaseEnvVars.length === 0;

export const firebaseConfigError = isFirebaseConfigured
  ? null
  : `Firebase is not configured. Set ${missingFirebaseEnvVars.join(', ')} in your environment (.env or deployment settings) and rebuild.`;

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;

function ensureFirebaseAuth(): Auth {
  if (!isFirebaseConfigured) {
    throw new Error(firebaseConfigError ?? 'Firebase configuration is missing.');
  }
  if (!cachedApp) {
    cachedApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
  }
  if (!cachedAuth) {
    cachedAuth = getAuth(cachedApp);
  }
  return cachedAuth;
}

export const auth: Auth | null = isFirebaseConfigured ? ensureFirebaseAuth() : null;

export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export const signInWithGoogle = () => signInWithPopup(ensureFirebaseAuth(), googleAuthProvider);
export const logOut = () => signOut(ensureFirebaseAuth());

/** Translates Firebase Auth errors into actionable messages. Returns null for silent cases. */
export function describeAuthError(err: unknown): string | null {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code: unknown }).code)
      : '';

  switch (code) {
    case 'auth/cancelled-popup-request':
      return null; // A newer popup superseded this one; not an error for the user.
    case 'auth/popup-closed-by-user':
      return 'Sign-in was cancelled before it finished. Please try again.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in popup. Allow popups for this site and try again.';
    case 'auth/unauthorized-domain':
      return `This site (${window.location.hostname}) is not authorized for sign-in. Add it under Firebase Console → Authentication → Settings → Authorized domains.`;
    case 'auth/network-request-failed':
      return 'Network error while contacting the sign-in service. Check your connection and try again.';
    case 'auth/too-many-requests':
      return 'Too many sign-in attempts. Please wait a moment and try again.';
    case 'auth/user-disabled':
      return 'This account has been disabled. Contact your administrator.';
    case 'auth/operation-not-allowed':
      return 'Google sign-in is not enabled for this project. Enable it in Firebase Console → Authentication → Sign-in method.';
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists with this email using a different sign-in method.';
    default:
      return err instanceof Error && err.message
        ? 'Unable to complete Google sign-in. Please try again.'
        : 'Unable to complete Google sign-in. Please verify popup permissions.';
  }
}

async function fetchWithToken(
  input: string,
  init: RequestInit,
  forceRefresh: boolean,
): Promise<Response> {
  const currentAuth = ensureFirebaseAuth();
  await currentAuth.authStateReady();
  const user = currentAuth.currentUser;
  if (!user) {
    throw new Error('Your session has ended. Please sign in again.');
  }
  const token = await user.getIdToken(forceRefresh);
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}

/**
 * fetch() with the current Firebase ID token. On a 401 (expired/revoked cached token) it
 * forces one token refresh and retries once before giving up.
 */
export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetchWithToken(input, init, false);
  if (res.status !== 401) return res;
  return fetchWithToken(input, init, true);
}

function statusMessage(status: number): string {
  if (status === 401) return 'Your session has expired. Please sign out and sign in again.';
  if (status === 403) return 'You do not have access to this resource.';
  if (status === 404) return 'The API endpoint could not be found. The backend may not be deployed or reachable.';
  if (status === 413) return 'The request is too large.';
  if (status === 429) return 'Too many requests. Please wait and try again.';
  if (status >= 500) return `The server reported an error (${status}). Please try again.`;
  return `Request failed (${status}).`;
}

/**
 * Parses a JSON API response and throws an Error with a meaningful message otherwise.
 * Prevents cryptic "Unexpected token '<'" errors when the API returns an HTML page.
 */
export async function readApiJson<T = any>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  const apiError =
    data && typeof data === 'object' && 'error' in data
      ? String((data as { error: unknown }).error)
      : '';
  if (!res.ok) {
    throw new Error(apiError || statusMessage(res.status));
  }
  if (data === null) {
    throw new Error(
      'The server returned an unexpected (non-JSON) response. The backend API may not be deployed or reachable.',
    );
  }
  return data as T;
}
