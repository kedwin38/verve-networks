/**
 * Minimal RouterOS API binary-protocol client (raw TCP, port 8728/8729).
 * Implements: word length-encoding, sentence framing, modern (6.43+) plain
 * login with legacy md5-challenge fallback, !re/!done/!trap/!fatal parsing.
 */
import { Socket } from 'node:net';
import { createHash } from 'node:crypto';

export type RosSentence = string[];
export interface RosReply { type: '!re' | '!done' | '!trap' | '!fatal'; words: Record<string, string>; raw: string[]; }

export class RosApiError extends Error {
  constructor(message: string, public readonly trapWords: Record<string, string> = {}) {
    super(message);
    this.name = 'RosApiError';
  }
}

// ── encoding ──────────────────────────────────────────────────────────────────
function encodeWord(word: string): Buffer {
  const payload = Buffer.from(word, 'utf8');
  const len = payload.length;
  let prefix: Buffer;
  if (len < 0x80) prefix = Buffer.from([len]);
  else if (len < 0x4000) prefix = Buffer.from([(len >> 8) | 0x80, len & 0xff]);
  else if (len < 0x200000) prefix = Buffer.from([(len >> 16) | 0xc0, (len >> 8) & 0xff, len & 0xff]);
  else if (len < 0x10000000) prefix = Buffer.from([(len >> 24) | 0xe0, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
  else prefix = Buffer.from([0xf0, (len >> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
  return Buffer.concat([prefix, payload]);
}

const ZERO = Buffer.from([0x00]);

class Decoder {
  private buf = Buffer.alloc(0);
  push(chunk: Buffer) { this.buf = Buffer.concat([this.buf, chunk]); }
  /** Returns [word, rest] or null when incomplete. */
  next(): [string, Buffer] | null {
    const b = this.buf;
    if (b.length === 0) return null;
    const first = b[0];
    let len = -1, headerLen = 1;
    if (first < 0x80) len = first;
    else if ((first & 0xc0) === 0x80) { if (b.length < 2) return null; len = ((first & 0x3f) << 8) | b[1]; headerLen = 2; }
    else if ((first & 0xe0) === 0xc0) { if (b.length < 3) return null; len = ((first & 0x1f) << 16) | (b[1] << 8) | b[2]; headerLen = 3; }
    else if ((first & 0xf0) === 0xe0) { if (b.length < 4) return null; len = ((first & 0x0f) << 24) | (b[1] << 16) | (b[2] << 8) | b[3]; headerLen = 4; }
    else if (first === 0xf0) { if (b.length < 5) return null; len = b.readUInt32BE(1); headerLen = 5; }
    if (len === 0) { this.buf = b.subarray(headerLen); return ['', b.subarray(headerLen)]; }
    if (b.length < headerLen + len) return null;
    const word = b.subarray(headerLen, headerLen + len).toString('utf8');
    this.buf = b.subarray(headerLen + len);
    return [word, this.buf];
  }
}

export class RosApiClient {
  private socket: Socket | null = null;
  private decoder = new Decoder();
  private pending: RosReply[][] = [];
  private waiters: { resolve: (v: RosReply[]) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }[] = [];
  private closed = false;

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly username: string,
    private readonly password: string,
    private readonly timeoutMs = 10_000,
  ) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = new Socket();
      const timer = setTimeout(() => { s.destroy(); reject(new Error(`RouterOS connect timeout ${this.host}:${this.port}`)); }, this.timeoutMs);
      s.connect(this.port, this.host, () => { clearTimeout(timer); resolve(); });
      s.on('error', (err) => this.failAll(err));
      s.on('close', () => { this.closed = true; this.failAll(new Error('RouterOS connection closed')); });
      s.on('data', (chunk) => this.onData(chunk));
      this.socket = s;
    });
  }

  private failAll(err: Error) {
    for (const w of this.waiters) { clearTimeout(w.timer); w.reject(err); }
    this.waiters = [];
  }

  private onData(chunk: Buffer) {
    this.decoder.push(chunk);
    for (;;) {
      const r = this.decoder.next();
      if (!r) break;
      const [word] = r;
      if (word === '') {                       // sentence terminator
        const sentence = this.takeSentence();
        if (sentence.length > 0 && this.pending.length >= 0 && this.waiters.length > 0) {
          const first = sentence[0];
          if (first === '!re' || first === '!done' || first === '!trap' || first === '!fatal') {
            const words: Record<string, string> = {};
            for (const w of sentence.slice(1)) {
              if (w.startsWith('=')) {
                const eq = w.indexOf('=', 1);
                words[w.slice(1, eq)] = w.slice(eq + 1);
              }
            }
            const reply: RosReply = { type: first as RosReply['type'], words, raw: sentence };
            const list = this.pending[this.pending.length - 1] ?? (this.pending.push([]), this.pending[this.pending.length - 1]);
            list.push(reply);
            if (first !== '!re') {             // terminal reply for current command
              const waiter = this.waiters.shift();
              if (waiter) { clearTimeout(waiter.timer); waiter.resolve(list); }
              this.pending.pop();
            }
          }
        }
      } else if (word.length > 0) {
        this.current.push(word);
      }
    }
  }
  private current: string[] = [];
  private takeSentence(): string[] {
    const s = this.current;
    this.current = [];
    return s;
  }

  /** Send a command sentence; resolves with replies when !done/!trap/!fatal arrives. */
  send(words: string[]): Promise<RosReply[]> {
    if (!this.socket || this.closed) return Promise.reject(new Error('RouterOS not connected'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.resolve !== resolve);
        reject(new Error(`RouterOS command timeout: ${words[0]}`));
      }, this.timeoutMs);
      this.waiters.push({ resolve, reject, timer });
      this.pending.push([]);
      const encoded = Buffer.concat([...words.map(encodeWord), ZERO]);
      this.socket!.write(encoded);
    });
  }

  async login(): Promise<void> {
    // Modern (6.43+): plain credentials on /login
    const replies = await this.send(['/login', `=name=${this.username}`, `=password=${this.password}`]);
    const done = replies.find((r) => r.type === '!done');
    if (done?.words.ret) {
      // Legacy challenge-response: md5(challenge + password)
      const challenge = Buffer.from(done.words.ret, 'hex');
      const md5 = createHash('md5').update(Buffer.concat([Buffer.from('\x00'), Buffer.from(this.password), challenge])).digest('hex');
      const replies2 = await this.send(['/login', `=name=${this.username}`, `=response=00${md5}`]);
      if (replies2.some((r) => r.type === '!trap')) throw new RosApiError('RouterOS login failed (legacy)');
    } else if (replies.some((r) => r.type === '!trap')) {
      throw new RosApiError('RouterOS login failed', replies.find((r) => r.type === '!trap')?.words ?? {});
    }
  }

  /** Convenience: command + key=value pairs; throws on trap. */
  async exec(command: string, params: Record<string, string | number | undefined>, query: Record<string, string | number> = {}): Promise<RosReply[]> {
    const words = [command];
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) words.push(`=${k}=${v}`);
    }
    for (const [k, v] of Object.entries(query)) {
      words.push(`?${k}=${v}`);
    }
    const replies = await this.send(words);
    const trap = replies.find((r) => r.type === '!trap' || r.type === '!fatal');
    if (trap) {
      const msg = trap.words.message ?? trap.words['!trap'] ?? 'RouterOS trap';
      // treat "already have such entry" as success for idempotent desired-state ops
      if (/already (have|exists)/i.test(msg)) return replies;
      throw new RosApiError(msg, trap.words);
    }
    return replies;
  }

  close(): void {
    this.closed = true;
    try { this.socket?.end(); this.socket?.destroy(); } catch { /* noop */ }
  }
}
