/**
 * PLT-7 / PLT-12: AES-256-GCM with the server's storage key, for anything kept that must not be readable
 * without it: stored objects, and the AI provider key set in the app.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const IV_BYTES = 12;
const TAG_BYTES = 16;

export function parseKey(hex: string): Buffer {
  const key = Buffer.from(hex, "hex");
  if (key.length !== 32) throw new Error("storage key must be 32 bytes of hex (AES-256)");
  return key;
}

/** PLT-7: AES-256-GCM before anything leaves the process. Layout: [12-byte IV][ciphertext][16-byte tag]. */
export function encrypt(key: Buffer, plaintext: Uint8Array): Uint8Array {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return new Uint8Array(Buffer.concat([iv, body, cipher.getAuthTag()]));
}

export function decrypt(key: Buffer, sealed: Uint8Array): Uint8Array {
  const buf = Buffer.from(sealed);
  if (buf.length < IV_BYTES + TAG_BYTES) throw new Error("stored object is too short to be encrypted");
  const iv = buf.subarray(0, IV_BYTES);
  const tag = buf.subarray(buf.length - TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return new Uint8Array(Buffer.concat([decipher.update(buf.subarray(IV_BYTES, buf.length - TAG_BYTES)), decipher.final()]));
}

/** PLT-12: a short secret sealed as base64 text, for a database column. */
export function sealText(hexKey: string, plaintext: string): string {
  return Buffer.from(encrypt(parseKey(hexKey), Buffer.from(plaintext, "utf8"))).toString("base64");
}

/** PLT-12: the plaintext of `sealText`'s output; throws if it was sealed with another key or changed. */
export function openText(hexKey: string, sealed: string): string {
  return Buffer.from(decrypt(parseKey(hexKey), Buffer.from(sealed, "base64"))).toString("utf8");
}
