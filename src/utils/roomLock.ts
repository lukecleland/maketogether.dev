// The UUID stays out of URLs, signalling metadata, snapshots and persistent storage.
// Active members retain an in-memory credential so a successor can admit guests.
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');

export async function roomCredential(room: string, key: string) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([room, key]))));
}

export async function roomProof(credential: string, nonce: string, peer: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(credential), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(JSON.stringify([nonce, peer]))));
}
