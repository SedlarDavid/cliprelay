import assert from 'node:assert/strict';
import { after, test } from 'node:test';

const slot = (letter: string, extra: object = {}) => ({ commit: letter.repeat(44), at: { '.sv': 'timestamp' }, ...extra });
const sealed = { iv: 'i'.repeat(16), ct: 'c' };

async function request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const url = `http://127.0.0.1:9000/${path}.json?ns=demo-cliprelay-default-rtdb`;
  const response = await fetch(url, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  await response.arrayBuffer();
  return response.ok;
}

after(() => request('DELETE', 'rooms/BBBB', undefined, { Authorization: 'Bearer owner' }));

test('rooms cannot be listed, and nothing outside them is reachable', async () => {
  assert.equal(await request('GET', 'rooms'), false);
  assert.equal(await request('GET', ''), false);
  assert.equal(await request('PUT', 'elsewhere', { a: 1 }), false);
  assert.equal(await request('PUT', 'rooms/BBBA/host', slot('a')), false);
  assert.equal(await request('PUT', 'rooms/BBBB/third', slot('a')), false);
});

test('a slot belongs to whoever took it first, until it is emptied', async () => {
  assert.equal(await request('PUT', 'rooms/BBBB/host', slot('a')), true);
  assert.equal(await request('PUT', 'rooms/BBBB/host', slot('a', sealed)), true);
  assert.equal(await request('PUT', 'rooms/BBBB/host', slot('b')), false);
  assert.equal(await request('DELETE', 'rooms/BBBB/host'), true);
  assert.equal(await request('PUT', 'rooms/BBBB/host', slot('b')), true);
});

test('an abandoned slot can be taken over after an hour', async () => {
  const owner = { Authorization: 'Bearer owner' };
  const left = (minutes: number) => slot('a', { at: Date.now() - minutes * 60_000 });
  await request('PUT', 'rooms/BBBC/host', left(50), owner);
  assert.equal(await request('PUT', 'rooms/BBBC/host', slot('b')), false);
  await request('PUT', 'rooms/BBBC/host', left(70), owner);
  assert.equal(await request('PUT', 'rooms/BBBC/host', slot('b')), true);
  await request('DELETE', 'rooms/BBBC', undefined, owner);
});

test('malformed and oversized slots are rejected', async () => {
  const bad = [
    slot('a', { commit: 'short' }),
    slot('a', { at: Date.now() + 3_600_000 }),
    { commit: 'a'.repeat(44) },
    slot('a', { pub: 'short' }),
    sealed,
    slot('a', { iv: sealed.iv }),
    slot('a', { ...sealed, note: 'x' }),
    slot('a', { ...sealed, ct: 'c'.repeat(350_001) }),
  ];
  for (const value of bad) assert.equal(await request('PUT', 'rooms/BBBB/guest', value), false);
});
