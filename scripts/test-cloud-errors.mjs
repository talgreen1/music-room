// Actual-service acceptance. Run after Database rules deploy, before Hosting.
// Creates/deletes only two disposable anonymous identities and their own error slots; never changes rooms/catalog/default/files.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { storageSession } from './github-storage-session.mjs';
const session = await storageSession(), users = [];
assert.notEqual(session.env.VITE_USE_FIREBASE_EMULATORS, 'true');
const request = (token, path, method = 'GET', body) => fetch(`${session.env.VITE_FIREBASE_DATABASE_URL.replace(/\/$/, '')}/${path}.json${token ? `?auth=${encodeURIComponent(token)}` : ''}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const denied = async response => assert.ok([401, 403].includes(response.status), `Expected access denial, received ${response.status}.`);
try {
  for (let n = 0; n < 2; n++) {
    const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${session.env.VITE_FIREBASE_API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }) });
    assert.ok(response.ok); const value = await response.json(); users.push({ uid: value.localId, token: value.idToken });
  }
  const path = `roomErrors/${users[0].uid}/0`, now = Date.now();
  const report = { id: randomBytes(16).toString('hex'), room: '000000', stage: 'authentication', createdAt: now, expiresAt: now + 604800000, receivedAt: { '.sv': 'timestamp' }, report: 'Redacted disposable startup failure' };
  await denied(await request('', path, 'PUT', report)); await denied(await request(users[1].token, path, 'PUT', report));
  for (const change of [{ room: 'bad' }, { token: 'reject' }, { report: 'x'.repeat(12001) }, { createdAt: now + 120000 }, { expiresAt: now + 120000 }, { receivedAt: now + 120000 }]) await denied(await request(users[0].token, path, 'PUT', { ...report, ...change }));
  await denied(await request(users[0].token, `roomErrors/${users[0].uid}/20`, 'PUT', report));
  assert.ok((await request(users[0].token, path, 'PUT', report)).ok, 'Errors may upload without joining a room.');
  assert.ok((await request(users[0].token, path, 'PUT', report)).ok, 'Identical retry must be idempotent.');
  await denied(await request(users[0].token, path, 'PUT', { ...report, id: randomBytes(16).toString('hex') }));
  await denied(await request(users[0].token, `${path}/report`, 'PUT', 'modified'));
  await denied(await request(users[0].token, path)); await denied(await request(users[1].token, path)); await denied(await request('', 'roomErrors'));
  await denied(await request(users[0].token, path, 'DELETE')); await denied(await request(users[0].token, 'roomErrors'));
  await denied(await request(users[0].token, 'rooms')); await denied(await request(users[0].token, `admins/${users[0].uid}`, 'PUT', true));
  assert.equal((await session.db(path)).report, report.report);
  await session.db(`roomErrors/${users[0].uid}`, 'DELETE'); assert.equal(await session.db(path), null);
  console.log('PASS: room-independent own-UID bounded error uploads; strict schema/rate limits; denied musician/anonymous reads/deletes and privilege escalation; Settings read/delete.');
} catch { console.error('Cloud error-report permission check failed; sensitive request details withheld.'); process.exitCode = 1; }
finally {
  let failed = false;
  for (const user of users) {
    try { await session.db(`roomErrors/${user.uid}`, 'DELETE'); } catch { failed = true; }
    try { const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:delete?key=${session.env.VITE_FIREBASE_API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: user.token }) }); if (!response.ok) failed = true; } catch { failed = true; }
  }
  if (failed) { console.error('Disposable error-report/identity cleanup incomplete.'); process.exitCode = 1; }
  else console.log('Disposable error reports and identities cleaned up.');
}
