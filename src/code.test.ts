import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateCode, isCode, normalizeCode } from './code.ts';

test('generated codes are valid and use the whole alphabet', () => {
  const codes = Array.from({ length: 2000 }, generateCode);
  assert.ok(codes.every(isCode));
  assert.equal(new Set(codes.join('')).size, 18);
});

test('a code can be typed sloppily', () => {
  assert.equal(normalizeCode(' kq-fr '), 'KQFR');
});

test('wrong length and unused characters are rejected', () => {
  for (const code of ['KQF', 'KQFRM', 'KQFA', 'KQF1', 'KQFZ']) assert.equal(isCode(code), false, code);
});
