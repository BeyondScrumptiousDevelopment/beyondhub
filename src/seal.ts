// Encrypts tokens stored in the database (AES-GCM) with a key derived from a Worker secret,
// so a copy of the database alone is useless.

const PREFIX = 'v1:';

async function keyFor(secret: string, purpose: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode(purpose), info: new Uint8Array() },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export const toBase64 = (bytes: Uint8Array) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
export const fromBase64 = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
export const toBase64Url = (bytes: Uint8Array) => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromBase64Url = (s: string) => fromBase64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));

export async function seal(secret: string, purpose: string, value: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyFor(secret, purpose), new TextEncoder().encode(value)));
  return `${PREFIX}${toBase64(iv)}.${toBase64(sealed)}`;
}

/** Returns null when the value can't be decrypted (for example, the secret was changed). */
export async function unseal(secret: string, purpose: string, stored: string): Promise<string | null> {
  if (!stored.startsWith(PREFIX)) return null;
  const [iv, sealed] = stored.slice(PREFIX.length).split('.');
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(iv) }, await keyFor(secret, purpose), fromBase64(sealed));
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}
