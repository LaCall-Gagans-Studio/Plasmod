// GitHub の API を、読み取り専用のトークンで読む（PR のマージでタスクを閉じる TaskSync が使う）。書き込みはしない。
type Json = Record<string, unknown>;

export class GitHub {
  constructor(
    private token: string,
    private fetchFn: typeof fetch = fetch,
    private base = "https://api.github.com",
  ) {}

  async get(path: string): Promise<Json> {
    const res = await this.fetchFn(`${this.base}${path}`, {
      headers: { Authorization: `Bearer ${this.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "plasmod" },
    });
    if (!res.ok) throw new Error(`GitHub ${path.split("?")[0]}: HTTP ${res.status}`);
    return (await res.json()) as Json;
  }
}
