import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agreeKey, checkNumber, commitTo, createIdentity, open, seal } from './crypto.ts';

async function pair(context = 'KQFR') {
  const [a, b] = await Promise.all([createIdentity(), createIdentity()]);
  return {
    a: await agreeKey(a.privateKey, b.pub, 'KQFR'),
    b: await agreeKey(b.privateKey, a.pub, context),
    pub: a.pub,
  };
}

test('both sides agree on a key and read each other', async () => {
  const { a, b, pub } = await pair();
  assert.equal(pub.length, 88, 'the length database.rules.json expects');
  const text = 'ipconfig /flushdns\r\nžluťoučký kůň 🐎\n';
  assert.equal(await open(b, 'host', await seal(a, 'host', text)), text);
});

test('an onlooker with the same code cannot read the text', async () => {
  const { a } = await pair();
  const onlooker = await pair();
  await assert.rejects(open(onlooker.a, 'host', await seal(a, 'host', 'secret')));
});

test('sides that saw different public keys or codes do not agree', async () => {
  const { a, b } = await pair('KQFS');
  await assert.rejects(open(b, 'host', await seal(a, 'host', 'secret')));
});

test('a commitment fits one public key, in the length the database expects', async () => {
  const [mine, other] = [await createIdentity(), await createIdentity()];
  assert.equal(mine.commit.length, 44);
  assert.equal(await commitTo(mine.pub), mine.commit);
  assert.notEqual(await commitTo(other.pub), mine.commit);
});

test('the check number changes when a key was swapped', async () => {
  assert.match(await checkNumber('KQFR|host|guest'), /^\d{3} \d{3}$/);
  assert.equal(await checkNumber('KQFR|host|guest'), await checkNumber('KQFR|host|guest'));
  assert.notEqual(await checkNumber('KQFR|host|attacker'), await checkNumber('KQFR|attacker|guest'));
});

test('text bounced back to its sender is rejected', async () => {
  const { a } = await pair();
  await assert.rejects(open(a, 'guest', await seal(a, 'host', 'secret')));
});

test('the largest allowed text fits the database limit', async () => {
  const { a, b } = await pair();
  const text = 'x'.repeat(256 * 1024);
  const sealed = await seal(a, 'host', text);
  assert.ok(sealed.ct.length <= 350_000);
  assert.equal(await open(b, 'host', sealed), text);
});
