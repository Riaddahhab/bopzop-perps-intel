/**
 * A small read-only HTTP client: timeout, 2 MB body cap, redirects refused, a per-source pace (requests a minute) and a
 * cooldown after a 429. Every external read of this project goes through it.
 */
export class SourceError extends Error {
  constructor(
    readonly code: "RATE_LIMITED" | "ACCESS_UNAVAILABLE" | "PROVIDER_UNAVAILABLE" | "TIMEOUT" | "RESPONSE_TOO_LARGE" | "MALFORMED_SOURCE",
    readonly retryAfterMs = 0,
    readonly extra: { status?: number; detail?: string; local?: boolean; retryable?: boolean } = {},
  ) {
    super(code);
  }
  get status(): number | undefined {
    return this.extra.status;
  }
  get detail(): string | undefined {
    return this.extra.detail;
  }
}
export const MAX_BODY = 2_000_000;
export class Http {
  private stamps: number[] = [];
  private coolUntil = 0;
  constructor(
    readonly name: string,
    private readonly perMinute: number,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 15_000,
  ) {}
  private async slot(): Promise<void> {
    const now = Date.now();
    if (now < this.coolUntil) throw new SourceError("RATE_LIMITED", this.coolUntil - now, { local: true });
    this.stamps = this.stamps.filter((t) => now - t < 60_000);
    if (this.stamps.length >= this.perMinute) throw new SourceError("RATE_LIMITED", 60_000 - (now - this.stamps[0]!), { local: true });
    this.stamps.push(now);
  }
  private async body(url: string, init: RequestInit): Promise<string> {
    await this.slot();
    let r: Response;
    try {
      r = await this.fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (e) {
      throw new SourceError(e instanceof Error && e.name === "TimeoutError" ? "TIMEOUT" : "PROVIDER_UNAVAILABLE");
    }
    if (!r.ok) {
      await r.body?.cancel().catch(() => undefined);
      if (r.status === 429) {
        this.coolUntil = Date.now() + 60_000;
        throw new SourceError("RATE_LIMITED", 60_000, { status: 429 });
      }
      throw new SourceError(r.status === 401 || r.status === 403 ? "ACCESS_UNAVAILABLE" : "PROVIDER_UNAVAILABLE", 60_000, { status: r.status });
    }
    if (Number(r.headers.get("content-length") ?? 0) > MAX_BODY) {
      await r.body?.cancel().catch(() => undefined);
      throw new SourceError("RESPONSE_TOO_LARGE");
    }
    const text = await r.text();
    if (text.length > MAX_BODY) throw new SourceError("RESPONSE_TOO_LARGE");
    return text;
  }
  async json(url: string, init: RequestInit = {}): Promise<unknown> {
    const t = await this.body(url, init);
    try {
      return JSON.parse(t) as unknown;
    } catch {
      throw new SourceError("MALFORMED_SOURCE");
    }
  }
  async text(url: string, init: RequestInit = {}): Promise<string> {
    return this.body(url, init);
  }
}
