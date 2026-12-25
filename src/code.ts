/**
 * Letters only: digits need Shift on a Czech layout, Y/Z swap between layouts, I/L/O are easy to misread.
 * No vowels, so a code never spells a word. Keep in step with database.rules.json.
 */
export const ALPHABET = 'BCDFGHJKMNPQRSTVWX';
export const CODE_LENGTH = 4;

/** A code only finds the room. It is not a secret the encryption relies on. */
export function generateCode(): string {
  // Bytes past the last full multiple of the alphabet would favour its first letters.
  const limit = 256 - (256 % ALPHABET.length);
  let code = '';
  while (code.length < CODE_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(CODE_LENGTH))) {
      if (byte < limit && code.length < CODE_LENGTH) code += ALPHABET[byte % ALPHABET.length];
    }
  }
  return code;
}

export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, '').slice(0, CODE_LENGTH);
}

export function isCode(code: string): boolean {
  return code.length === CODE_LENGTH && [...code].every((letter) => ALPHABET.includes(letter));
}
