import assert from 'node:assert/strict';
import { after, test } from 'node:test';

const slot = (letter: string, extra: object = {}) => ({ commit: letter.repeat(44), ...extra });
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

test('malformed and oversized slots are rejected', async () => {
  const bad = [
    { commit: 'short' },
    slot('a', { pub: 'short' }),
    sealed,
    slot('a', { iv: sealed.iv }),
    slot('a', { ...sealed, note: 'x' }),
    slot('a', { ...sealed, ct: 'c'.repeat(350_001) }),
  ];
  for (const value of bad) assert.equal(await request('PUT', 'rooms/BBBB/guest', value), false);
});
