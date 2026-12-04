import { initializeApp, getApps } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { currentOrAnonymousUser } from './musician-auth';
import { roomErrorQueue } from './error-reporting';
const env = import.meta.env;
/** Independent from room subscriptions: even a failed/expired room may report errors. */
export function startErrorReporting() {
  const cloud = Boolean(env.VITE_FIREBASE_API_KEY && env.VITE_FIREBASE_DATABASE_URL && env.VITE_FIREBASE_PROJECT_ID && env.VITE_FIREBASE_AUTH_DOMAIN);
  let localSession = false;
  return roomErrorQueue.start(async (slot, value, signal) => {
    if (cloud && env.VITE_USE_FIREBASE_EMULATORS !== 'true') {
      const app = getApps().find(app => app.name === '[DEFAULT]') || initializeApp({ apiKey: env.VITE_FIREBASE_API_KEY, authDomain: env.VITE_FIREBASE_AUTH_DOMAIN, databaseURL: env.VITE_FIREBASE_DATABASE_URL, projectId: env.VITE_FIREBASE_PROJECT_ID });
      const auth = getAuth(app); await auth.authStateReady(); if (signal.aborted) throw new Error('Cancelled.');
      // Reuse the musician identity; never use Settings or sign out an existing user.
      const user = await currentOrAnonymousUser(auth);
      const token = await user.getIdToken(); if (signal.aborted || auth.currentUser?.uid !== user.uid) throw new Error('Session changed.');
      const response = await fetch(`${env.VITE_FIREBASE_DATABASE_URL.replace(/\/$/, '')}/roomErrors/${encodeURIComponent(user.uid)}/${slot}.json?auth=${encodeURIComponent(token)}`, {
        method: 'PUT', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...value, receivedAt: { '.sv': 'timestamp' } })
      });
      if (!response.ok) throw new Error('Report upload unavailable.');
    } else if (env.DEV && !cloud && env.VITE_USE_FIREBASE_EMULATORS !== 'true') {
      if (!localSession) { const response = await fetch('/api/local-rooms/error-session', { method: 'POST', signal }); if (!response.ok) throw new Error('Report session unavailable.'); localSession = true; }
      const response = await fetch(`/api/local-rooms/errors/${slot}`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
      if (response.status === 401) localSession = false;
      if (!response.ok) throw new Error('Report upload unavailable.');
    } else throw new Error('No report server configured.');
  });
}
