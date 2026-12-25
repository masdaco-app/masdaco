// The same locks as src/MasdaCo.Client/Crypto/Locks.cs, with what every iPhone browser has built in (WebCrypto).
// shared/vectors/locks.json holds samples made by the C# code; both sides are tested against it.
const Locks = (function () {
  const S = crypto.subtle, utf8 = s => new TextEncoder().encode(s);
  const b64 = b => { let s = ''; for (const x of new Uint8Array(b)) s += String.fromCharCode(x); return btoa(s); };
  const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const url = b => b64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
  const P256 = { name: 'ECDH', namedCurve: 'P-256' };

  const aes = raw => S.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  async function lock(key, plain, about) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    return join(iv, new Uint8Array(await S.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(about) }, key, plain)));
  }
  async function unlock(key, box, about) {
    if (box.length < 28) throw new Error('too short');
    return new Uint8Array(await S.decrypt({ name: 'AES-GCM', iv: box.subarray(0, 12), additionalData: utf8(about) }, key, box.subarray(12)));
  }

  const about = (kind, epoch, place, writer) => `MasdaCo|${kind}|${epoch}|${place}|${writer}`;
  async function lockText(key, epoch, place, writer, text) { return `enc1:${epoch}:` + b64(await lock(key, utf8(text), about('text', epoch, place, writer))); }
  async function unlockText(key, place, writer, text) {
    const m = /^enc1:(\d+):(.*)$/.exec(text);
    if (!m) throw new Error('not locked');
    return new TextDecoder().decode(await unlock(key, bytes(m[2]), about('text', Number(m[1]), place, writer)));
  }

  // ---- a key handed to one device ----
  const point = p => S.importKey('raw', p, P256, false, []);
  function privateKey(pub, d) {
    const p = bytes(pub);
    return S.importKey('jwk', { kty: 'EC', crv: 'P-256', x: url(p.subarray(1, 33)), y: url(p.subarray(33)), d: url(bytes(d)) }, P256, false, ['deriveBits']);
  }
  async function shared(mine, theirs, oneTime, receiver) {
    const secret = await S.digest('SHA-256', await S.deriveBits({ name: 'ECDH', public: theirs }, mine, 256));
    const k = await S.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
    return S.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: join(oneTime, receiver), info: utf8('MasdaCo grant v1') }, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function openKey(pub, priv, box, words) {
    const b = bytes(box);
    if (b.length !== 65 + 12 + 32 + 16) throw new Error('not a locked key');
    const one = b.slice(0, 65);
    return unlock(await shared(priv, await point(one), one, bytes(pub)), b.subarray(65), words);
  }

  // ---- this device's own pair, and the company keys it holds (never readable again once stored) ----
  const hex = b => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');
  async function newPair() {
    const k = await S.generateKey(P256, false, ['deriveBits']);
    return { publicKey: b64(await S.exportKey('raw', k.publicKey)), privateKey: k.privateKey };
  }
  const holdKey = async raw => ({ aes: await aes(raw), mac: await S.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']) });
  /** Only someone holding the previous company key can vouch for the next one. */
  const nextKeyProof = async (previousMac, epoch, raw) => hex(await S.sign('HMAC', previousMac, utf8(`next|${epoch}|` + hex(await S.digest('SHA-256', raw)))));
  async function deviceCode(publicKey) {
    const h = new DataView(await S.digest('SHA-256', utf8('MasdaCo device|' + publicKey)));
    return (h.getBigUint64(0) % 10000000000000000n).toString().padStart(16, '0').replace(/(.{4})(?=.)/g, '$1 ');
  }

  // ---- voice: "MCV1", the key's number (4 bytes), then the locked sound ----
  async function lockVoice(key, epoch, place, writer, sound) {
    const head = new Uint8Array(8); head.set(utf8('MCV1')); new DataView(head.buffer).setInt32(4, epoch);
    return join(head, await lock(key, sound, about('voice', epoch, place, writer)));
  }
  function voiceEpoch(box) {
    return box.length > 8 && String.fromCharCode(...box.subarray(0, 4)) === 'MCV1' ? new DataView(box.buffer, box.byteOffset).getInt32(4) : 0;
  }
  const unlockVoice = (key, place, writer, box) => unlock(key, box.subarray(8), about('voice', voiceEpoch(box), place, writer));
  // ---- a picture or video (2026-12-22): the same box, locked as 'photo' or 'video' so one can't pass for another ----
  async function unlockMedia(key, place, writer, kind, box) {
    if (kind !== 'photo' && kind !== 'video') throw new Error('kind');
    return unlock(key, box.subarray(8), about(kind, voiceEpoch(box), place, writer));
  }

  // ---- the Owner's phrase ----
  function normal(phrase) {
    return phrase.normalize('NFKC').toLowerCase().replace(/[\u200c\u200d\u200e\u200f\ufeff]/g, '').replace(/[\u064a\u0649]/g, '\u06cc').replace(/\u0643/g, '\u06a9')
      .replace(/[\u06f0-\u06f9]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x06f0 + 48)).replace(/[\u0660-\u0669]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x0660 + 48))
      .replace(/\s+/g, ' ').trim();
  }
  /** The form since 2026-12-24 (Locks.Joined): no spaces at all, so "می روم", "می‌روم" and "میروم" are the same phrase. */
  const joined = phrase => normal(phrase).replace(/ /g, '');
  async function openWith(text, v) {
    const k = await S.importKey('raw', utf8(text), 'PBKDF2', false, ['deriveKey']);
    const key = await S.deriveKey({ name: 'PBKDF2', hash: 'SHA-512', salt: bytes(v.salt), iterations: v.iterations }, k, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    return b64(await unlock(key, bytes(v.sealed), 'MasdaCo vault|' + v.publicKey));
  }
  /** The new form first, then the old one (spaces kept) for a vault locked before, so nobody is locked out. */
  async function openVault(phrase, v) {
    if (v.iterations < 600000 || v.iterations > 10000000) throw new Error('refused');
    try { return await openWith(joined(phrase), v); }
    catch (e) { if (joined(phrase) === normal(phrase)) throw e; }
    return openWith(normal(phrase), v);
  }
  return { aes, lock, unlock, lockText, unlockText, privateKey, openKey, openVault, normal, joined, bytes, b64, hex, newPair, holdKey, nextKeyProof, deviceCode, lockVoice, voiceEpoch, unlockVoice, unlockMedia };
})();
if (typeof module !== 'undefined') module.exports = Locks;
