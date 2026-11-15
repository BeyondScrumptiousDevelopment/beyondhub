import type { Env } from './env';
import { UserError } from './security';
import { fromBase64Url, toBase64Url } from './seal';

// Phone and browser notifications using the standard Web Push protocol (RFC 8030/8291/8292):
// messages go straight to Apple, Google or Mozilla's push service, encrypted so only the
// device can read them. No third-party service or fee.

// Subscriptions must point at a real push service, so the Worker never calls other addresses.
const PUSH_HOSTS = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

export function isPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(url.hostname));
  } catch {
    return false;
  }
}

interface VapidKeys { publicKey: string; privateJwk: JsonWebKey }

/** The app's signing key pair, made the first time it's needed. */
export async function vapidKeys(env: Env): Promise<VapidKeys> {
  const row = await env.DB.prepare("SELECT value FROM app_keys WHERE id = 'vapid'").first<{ value: string }>();
  if (row) return JSON.parse(row.value) as VapidKeys;
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const keys: VapidKeys = {
    publicKey: toBase64Url(new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)),
    privateJwk: (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey,
  };
  await env.DB.prepare("INSERT OR IGNORE INTO app_keys (id, value) VALUES ('vapid', ?)").bind(JSON.stringify(keys)).run();
  // If two requests raced, use whichever was saved first.
  const saved = await env.DB.prepare("SELECT value FROM app_keys WHERE id = 'vapid'").first<{ value: string }>();
  return JSON.parse(saved!.value) as VapidKeys;
}

async function vapidHeader(keys: VapidKeys, endpoint: string, subject: string): Promise<string> {
  const enc = (o: unknown) => toBase64Url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: subject,
  })}`;
  const key = await crypto.subtle.importKey('jwk', keys.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned)));
  return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${keys.publicKey}`;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
};
const utf8 = (s: string) => new TextEncoder().encode(s);

/** Encrypts a message for one device (the "aes128gcm" format of RFC 8188/8291). */
export async function encryptPayload(p256dh: string, auth: string, plaintext: Uint8Array): Promise<Uint8Array> {
  const uaPublic = fromBase64Url(p256dh);
  const authSecret = fromBase64Url(auth);
  const local = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const asPublic = new Uint8Array((await crypto.subtle.exportKey('raw', local.publicKey)) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm, local.privateKey, 256));

  const ikm = await hkdf(authSecret, shared, concat(utf8('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, utf8('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, utf8('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // One record: the message followed by the 0x02 "last record" delimiter.
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(plaintext, new Uint8Array([2]))));
  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, ciphertext);
}

export interface PushMessage {
  title: string;
  body: string;
  /** Page in the hub to open when tapped, e.g. "#/emails". */
  url: string;
  /** Notifications with the same tag replace each other instead of stacking. */
  tag?: string;
}

interface Subscription { id: number; endpoint: string; p256dh: string; auth: string }

/** Sends to every device of the given staff. Devices that have unsubscribed are removed. */
export async function pushTo(env: Env, emails: string[], message: PushMessage): Promise<number> {
  if (!emails.length) return 0;
  const { results } = await env.DB.prepare(
    `SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE lower(user_email) IN (${emails.map(() => '?').join(', ')}) LIMIT 5`,
  )
    .bind(...emails.map((e) => e.toLowerCase()))
    .all<Subscription>();
  return sendToSubscriptions(env, results, message);
}

export async function sendToSubscriptions(env: Env, subs: Subscription[], message: PushMessage): Promise<number> {
  if (!subs.length) return 0;
  const keys = await vapidKeys(env);
  const subject = `https://${env.HUB_HOST || 'hub.beyondscrumptious.com'}`;
  const payload = utf8(JSON.stringify(message).slice(0, 3000));
  let sent = 0;
  for (const sub of subs) {
    if (!isPushEndpoint(sub.endpoint)) continue;
    try {
      const res = await fetch(sub.endpoint, {
        method: 'POST',
        headers: {
          Authorization: await vapidHeader(keys, sub.endpoint, subject),
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: String(24 * 3600),
          Urgency: 'normal',
          ...(message.tag ? { Topic: message.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) } : {}),
        },
        body: await encryptPayload(sub.p256dh, sub.auth, payload),
      });
      if (res.status === 404 || res.status === 410) {
        await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(sub.id).run();
      } else if (res.ok) {
        sent++;
      } else {
        console.error('Push refused', res.status, (await res.text()).slice(0, 200));
      }
    } catch (err) {
      console.error('Push failed', err);
    }
  }
  return sent;
}

export function validateSubscription(b: Record<string, unknown>): { endpoint: string; p256dh: string; auth: string } {
  const keys = (b.keys ?? {}) as Record<string, unknown>;
  const endpoint = String(b.endpoint ?? '').slice(0, 1000);
  const p256dh = String(keys.p256dh ?? '').slice(0, 200);
  const auth = String(keys.auth ?? '').slice(0, 100);
  if (!isPushEndpoint(endpoint)) throw new UserError("This browser's notification service isn't supported.");
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,32}$/.test(auth)) throw new UserError('That notification sign-up looks wrong. Try again.');
  return { endpoint, p256dh, auth };
}
