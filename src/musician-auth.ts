import { signInAnonymously, type Auth, type User } from 'firebase/auth';
const pending = new WeakMap<Auth, Promise<User>>();
/** Room startup and background reporting must never create competing musician identities. */
export function currentOrAnonymousUser(auth: Auth): Promise<User> {
  if (auth.currentUser) return Promise.resolve(auth.currentUser);
  const existing = pending.get(auth); if (existing) return existing;
  const signingIn = signInAnonymously(auth).then(result => result.user).finally(() => pending.delete(auth));
  pending.set(auth, signingIn); return signingIn;
}
