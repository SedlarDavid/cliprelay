const CURVE = { name: 'ECDH', namedCurve: 'P-256' };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type Identity = { pub: string; commit: string; privateKey: CryptoKey };
export type Sealed = { iv: string; ct: string };

/** A key pair for one pairing. The private half never leaves this page. */
export async function createIdentity(): Promise<Identity> {
  const pair = await crypto.subtle.generateKey(CURVE, false, ['deriveBits']);
  const pub = toBase64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  return { pub, commit: await commitTo(pub), privateKey: pair.privateKey };
}

/** Pins a public key without showing it. */
export async function commitTo(pub: string): Promise<string> {
  return toBase64(await digest(`commit|${pub}`));
}

/** Six digits that match on both devices only if nobody swapped a public key in between. */
export async function checkNumber(context: string): Promise<string> {
  const hash = await digest(`check|${context}`);
  const digits = String(new DataView(hash.buffer).getUint32(0) % 1_000_000).padStart(6, '0');
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

/** Both sides get the same key only if they agree on `context`: the code and both public keys. */
export async function agreeKey(privateKey: CryptoKey, peerPub: string, context: string): Promise<CryptoKey> {
  const peer = await crypto.subtle.importKey('raw', fromBase64(peerPub), CURVE, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, privateKey, 256);
  const base = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: encoder.encode(`cliprelay/v1|${context}`) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** `slot` is authenticated, so text cannot be bounced back to its sender as if the other side wrote it. */
export async function seal(key: CryptoKey, slot: string, text: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(slot) },
    key,
    encoder.encode(text),
  );
  return { iv: toBase64(iv), ct: toBase64(new Uint8Array(ct)) };
}

export async function open(key: CryptoKey, slot: string, sealed: Sealed): Promise<string> {
  const text = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(sealed.iv), additionalData: encoder.encode(slot) },
    key,
    fromBase64(sealed.ct),
  );
  return decoder.decode(text);
}

export function byteLength(text: string): number {
  return encoder.encode(text).length;
}

async function digest(text: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`cliprelay/v1|${text}`)));
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  // Spreading a large array into one call overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}
