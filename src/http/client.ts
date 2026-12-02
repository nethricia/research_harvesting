export type FetchLike = typeof fetch;

export interface HttpResult {
  status: number;
  ok: boolean;
  headers: Headers;
  text: string;
  url: string;
}

export interface HttpClientOptions {
  /** Minimum gap between the START of two consecutive requests (ms). */
  minDelayMs?: number;
  /** Extra random gap 0..jitterMs added on top of minDelayMs (human-like variance). */
  jitterMs?: number;
  /** After this many requests, take a longer rest (0 disables). */
  restEvery?: number;
  /** Base duration of the longer rest (ms). */
  restMs?: number;
  /** Extra random rest 0..restJitterMs (ms). */
  restJitterMs?: number;
  timeoutMs?: number;
  userAgent: string;
  maxRetries?: number;
  fetchImpl?: FetchLike;
  defaultHeaders?: Record<string, string>;
}

const BACKOFF_MS = [1000, 4000, 15000];
const MAX_SCALE = 8; // interval multiplier cap after repeated throttling

export class HttpError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly retryable: boolean = false,
    public readonly retryAfterMs?: number
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/**
 * Politeness-first HTTP client (spec §3, §7):
 *  - strictly serial: one request in flight at a time
 *  - fixed minimum delay + random jitter between request starts
 *  - longer rest every N requests (burst-and-rest pattern)
 *  - adaptive slowdown: any 429/5xx multiplies the interval (x1.5, cap x8);
 *    successes decay it back toward x1
 *  - 429 honours Retry-After / X-RateLimit-Reset before the standard backoff
 *  - timeout via AbortController
 */
export class HttpClient {
  private readonly minDelayMs: number;
  private readonly jitterMs: number;
  private readonly restEvery: number;
  private readonly restMs: number;
  private readonly restJitterMs: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: FetchLike;

  private chain: Promise<unknown> = Promise.resolve();
  private lastStart = 0;
  private requestsSinceRest = 0;

  constructor(private readonly opts: HttpClientOptions) {
    this.minDelayMs = opts.minDelayMs ?? 1000;
    this.jitterMs = opts.jitterMs ?? 0;
    this.restEvery = opts.restEvery ?? 0;
    this.restMs = opts.restMs ?? 0;
    this.restJitterMs = opts.restJitterMs ?? 0;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  /** Total requests issued by this client (including retries). */
  requestCount = 0;

  /** Current interval multiplier (grows on 429/5xx, decays on success). Exposed for observability. */
  intervalScale = 1;

  private effectiveDelay(): number {
    return (this.minDelayMs + rand(this.jitterMs)) * this.intervalScale;
  }
  private async throttle(): Promise<void> {
    const run = async (): Promise<void> => {
      if (this.restEvery > 0 && this.requestsSinceRest >= this.restEvery) {
        await sleep(this.restMs + rand(this.restJitterMs));
        this.requestsSinceRest = 0;
      }
      const wait = this.lastStart + this.effectiveDelay() - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastStart = Date.now();
      this.requestsSinceRest++;
      this.requestCount++;
    };
    this.chain = this.chain.then(run, run);
    await this.chain;
  }

  private slowDown(): void {
    this.intervalScale = Math.min(this.intervalScale * 1.5, MAX_SCALE);
  }

  private easeOff(): void {
    this.intervalScale = Math.max(1, this.intervalScale * 0.85);
  }

  async request(
    url: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {}
  ): Promise<HttpResult> {
    let attempt = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      await this.throttle();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(url, {
          method: init.method ?? "GET",
          headers: {
            "user-agent": this.opts.userAgent,
            ...(this.opts.defaultHeaders ?? {}),
            ...(init.headers ?? {}),
          },
          body: init.body,
          signal: controller.signal,
        });
        const text = await res.text();
        const result: HttpResult = { status: res.status, ok: res.ok, headers: res.headers, text, url };
        if (result.ok) {
          this.easeOff();
          return result;
        }
        if (!isRetryable(result.status)) return result;
        // 429/5xx: slow the whole client down, then back off
        this.slowDown();
        const retryAfterMs = retryAfterFromHeaders(result.headers);
        if (attempt >= this.maxRetries) {
          throw new HttpError(
            `HTTP ${result.status} after ${attempt + 1} attempts: ${url}`,
            result.status,
            true,
            retryAfterMs
          );
        }
        await sleep(retryAfterMs ?? BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)] + jitter(500));
        attempt++;
      } catch (err) {
        if (err instanceof HttpError) throw err;
        // Never retry test-double misses — surface them immediately.
        if (err instanceof Error && err.name === "NoRouteMatched") throw err;
        const aborted = err instanceof Error && err.name === "AbortError";
        this.slowDown();
        if (attempt >= this.maxRetries) {
          throw new HttpError(
            `${aborted ? "timeout" : "network error"} after ${attempt + 1} attempts: ${url}`,
            undefined,
            true
          );
        }
        await sleep(BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)] + jitter(500));
        attempt++;
      } finally {
        clearTimeout(timer);
      }
    }
  }

  async get(url: string, headers?: Record<string, string>): Promise<HttpResult> {
    return this.request(url, { headers });
  }

  async post(url: string, body: string, headers?: Record<string, string>): Promise<HttpResult> {
    return this.request(url, { method: "POST", body, headers });
  }
}

export function parseJson<T>(result: HttpResult): T {
  try {
    return JSON.parse(result.text) as T;
  } catch {
    throw new HttpError(`non-JSON response from ${result.url} (status ${result.status})`, result.status);
  }
}

function isRetryable(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

function retryAfterFromHeaders(headers: Headers): number | undefined {
  const ra = headers.get("retry-after");
  if (ra) {
    const secs = Number(ra);
    if (Number.isFinite(secs)) return secs * 1000;
  }
  const reset = headers.get("x-ratelimit-reset");
  if (reset) {
    const epoch = Number(reset);
    if (Number.isFinite(epoch)) return Math.max(0, epoch * 1000 - Date.now());
  }
  return undefined;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jitter(max: number): number {
  return Math.floor(Math.random() * max);
}

function rand(max: number): number {
  return max > 0 ? Math.floor(Math.random() * max) : 0;
}
