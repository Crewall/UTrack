// A self-made ("self-signed") HTTPS certificate for the office server, built with
// Node's own crypto (no extra tools). Browsers show a one-time warning for it, but
// after "Proceed" the page counts as secure, so phones may use the microphone.
//
// The certificate lists the PC's LAN addresses; it is renewed when they change.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// ---- minimal DER (ASN.1) encoding ---------------------------------------------

function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

const tlv = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
};
const seq = (...p: Buffer[]) => tlv(0x30, ...p);
const set = (...p: Buffer[]) => tlv(0x31, ...p);
const explicit = (n: number, inner: Buffer) => tlv(0xa0 + n, inner);
const nul = () => Buffer.from([0x05, 0x00]);
const octets = (b: Buffer) => tlv(0x04, b);
const bits = (b: Buffer) => tlv(0x03, Buffer.from([0]), b);
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));

function int(b: Buffer): Buffer {
  return tlv(0x02, b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
}

function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [40 * a + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) chunk.unshift(0x80 | (v & 0x7f));
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

function time(d: Date): Buffer {
  const p = (n: number) => String(n).padStart(2, '0');
  const body = `${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  const y = d.getUTCFullYear();
  return y < 2050 ? tlv(0x17, Buffer.from(String(y).slice(2) + body)) : tlv(0x18, Buffer.from(String(y) + body));
}

const SHA256_RSA = seq(oid('1.2.840.113549.1.1.11'), nul());

/** Builds a self-signed certificate for the given IPv4 addresses (+ localhost). */
export function makeCertificate(ips: string[], days = 730): { cert: string; key: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const name = seq(set(seq(oid('2.5.4.3'), utf8('UTrack office server'))));
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  const now = Date.now();
  const san = seq(
    ...ips.map((ip) => tlv(0x87, Buffer.from(ip.split('.').map(Number)))), // iPAddress
    tlv(0x82, Buffer.from('localhost')), // dNSName
  );
  const extensions = explicit(3, seq(
    seq(oid('2.5.29.17'), octets(san)), // subjectAltName: which addresses it is for
    seq(oid('2.5.29.19'), octets(seq())), // basicConstraints: not a CA
    seq(oid('2.5.29.37'), octets(seq(oid('1.3.6.1.5.5.7.3.1')))), // extendedKeyUsage: serverAuth
  ));
  const tbs = seq(
    explicit(0, int(Buffer.from([2]))), // version 3
    int(serial),
    SHA256_RSA,
    name,
    seq(time(new Date(now - 86_400_000)), time(new Date(now + days * 86_400_000))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions,
  );
  const signature = crypto.sign('sha256', tbs, privateKey);
  const der = seq(tbs, SHA256_RSA, bits(signature));
  const b64 = der.toString('base64').replace(/(.{64})/g, '$1\n').trim();
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

/**
 * Loads data/https/{cert,key}.pem, or makes new ones when missing, expiring soon, or not
 * covering one of the current LAN addresses.
 */
export function loadOrMakeCertificate(dir: string, ips: string[]): { cert: string; key: string } {
  const certFile = path.join(dir, 'cert.pem');
  const keyFile = path.join(dir, 'key.pem');
  try {
    const cert = fs.readFileSync(certFile, 'utf8');
    const key = fs.readFileSync(keyFile, 'utf8');
    const x = new crypto.X509Certificate(cert);
    const fresh = new Date(x.validTo).getTime() - Date.now() > 30 * 86_400_000;
    const covers = ips.every((ip) => (x.subjectAltName ?? '').includes(`IP Address:${ip}`));
    if (fresh && covers) return { cert, key };
  } catch {
    /* none yet or unreadable: make a new one */
  }
  const made = makeCertificate(ips);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(certFile, made.cert);
  fs.writeFileSync(keyFile, made.key, { mode: 0o600 });
  return made;
}
