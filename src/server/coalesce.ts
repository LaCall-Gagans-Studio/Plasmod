// 同じ問い合わせを束ねる: 実行中のものがあれば同じ結果を返し、終わった結果も ttlMs だけ使い回す。
// エージェントの数・端末の数に関わらず、バックエンド（Hermes など）への問い合わせを一定に保つための小さな部品。
// 失敗は覚えない（次の呼び出しでやり直す）。ttlMs が 0 以下なら、実行中のものを束ねるだけで結果は覚えない。

export class Coalescer<T> {
  private running = new Map<string, Promise<T>>();
  private done = new Map<string, { at: number; value: T }>();

  constructor(
    private ttlMs: number,
    private now: () => number = Date.now,
  ) {}

  get(key: string, run: () => Promise<T>): Promise<T> {
    const hit = this.done.get(key);
    if (hit && this.ttlMs > 0 && this.now() - hit.at < this.ttlMs) return Promise.resolve(hit.value);
    const going = this.running.get(key);
    if (going) return going;
    const p = run().then(
      (value) => {
        if (this.running.get(key) === p) this.running.delete(key);
        if (this.ttlMs > 0) this.done.set(key, { at: this.now(), value });
        return value;
      },
      (e) => {
        if (this.running.get(key) === p) this.running.delete(key);
        throw e;
      },
    );
    this.running.set(key, p);
    return p;
  }

  /** 覚えた結果を捨てる（変更を入れた直後など、次は取り直したいとき）。key を渡さなければ全部 */
  forget(key?: string) {
    if (key === undefined) this.done.clear();
    else this.done.delete(key);
  }
}
