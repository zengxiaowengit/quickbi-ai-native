// Buffer 里服务端用到的那几个方法
const hex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
export class Buffer extends Uint8Array {
  static override from(x: any): Buffer { const b: Uint8Array = typeof x === 'string' ? new TextEncoder().encode(x) : new Uint8Array(x), out = new Buffer(b.length); out.set(b); return out; }
  static concat(xs: Uint8Array[]): Buffer { const out = new Buffer(xs.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of xs) { out.set(x, at); at += x.length; } return out; }
  override toString(enc = 'utf8'): string {
    if (enc === 'hex') return hex(this);
    if (enc === 'base64url') return btoa(String.fromCharCode(...this)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return new TextDecoder().decode(this);
  }
}
