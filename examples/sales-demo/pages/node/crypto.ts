// node:crypto 的浏览器版。只实现演示用到的；登录、签名这些演示里不会走到，调用就报错。
import { Buffer } from './buffer';

export const randomUUID = () => crypto.randomUUID();
export const randomBytes = (n: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(n)));
export const timingSafeEqual = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

const PRIMES: number[] = [];
for (let n = 2; PRIMES.length < 64; n++) if (PRIMES.every(p => n % p)) PRIMES.push(n);
const frac = (x: number) => ((x - Math.floor(x)) * 2 ** 32) | 0, K = PRIMES.map(p => frac(Math.cbrt(p)));
/** 同步的 SHA-256。浏览器自带的只有异步的，服务端代码要同步拿结果 */
export function sha256(data: Uint8Array): Uint8Array {
  const size = data.length, m = new Uint8Array(((size + 72) >> 6) << 6), v = new DataView(m.buffer), h = PRIMES.slice(0, 8).map(p => frac(Math.sqrt(p))), w = new Int32Array(64), r = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  m.set(data); m[size] = 0x80; v.setUint32(m.length - 8, Math.floor(size / 2 ** 29)); v.setUint32(m.length - 4, size << 3);
  for (let o = 0; o < m.length; o += 64) {
    for (let i = 0; i < 64; i++) w[i] = i < 16 ? v.getInt32(o + i * 4) : (w[i - 16] + w[i - 7] + (r(w[i - 15], 7) ^ r(w[i - 15], 18) ^ (w[i - 15] >>> 3)) + (r(w[i - 2], 17) ^ r(w[i - 2], 19) ^ (w[i - 2] >>> 10))) | 0;
    let [a, b, c, d, e, f, g, z] = h;
    for (let i = 0; i < 64; i++) {
      const t = (z + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0, u = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      z = g; g = f; f = e; e = (d + t) | 0; d = c; c = b; b = a; a = (t + u) | 0;
    }
    [a, b, c, d, e, f, g, z].forEach((x, i) => { h[i] = (h[i] + x) | 0; });
  }
  const out = new DataView(new ArrayBuffer(32));
  h.forEach((x, i) => out.setInt32(i * 4, x));
  return new Uint8Array(out.buffer);
}
export function createHash(_: 'sha256') {
  const parts: Uint8Array[] = [];
  const it = { update(s: string | Uint8Array) { parts.push(Buffer.from(s as string)); return it; }, digest: (enc: string) => Buffer.from(sha256(Buffer.concat(parts))).toString(enc) };
  return it;
}
const no = (name: string) => (): never => { throw new Error(`在线预览里不支持 ${name}`); };
export const createHmac = no('createHmac'), createCipheriv = no('createCipheriv'), createDecipheriv = no('createDecipheriv'), createPublicKey = no('createPublicKey'), hkdfSync = no('hkdfSync'), verify = no('verify');
