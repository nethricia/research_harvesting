import type { FetchLike } from "../../src/http/client.js";

export interface FakeRoute {
  /** Match by URL predicate. */
  match: (url: string, init: { method?: string; body?: string }) => boolean;
  /** Return the response; text defaults to "{}" when a body object is given. */
  respond: (url: string, init: { method?: string; body?: string }) => {
    status: number;
    json?: unknown;
    text?: string;
    headers?: Record<string, string>;
  };
}

export class NoRouteMatched extends Error {
  constructor(public readonly url: string, public readonly method: string) {
    super(`fakeFetch: no route matched ${method} ${url}`);
    this.name = "NoRouteMatched";
  }
}

/** Build a fetch-like function serving scripted routes. */
export function fakeFetch(routes: FakeRoute[]): FetchLike {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    for (const route of routes) {
      if (route.match(url, { method, body })) {
        const r = route.respond(url, { method, body });
        const responseBody = r.text ?? (r.json !== undefined ? JSON.stringify(r.json) : "{}");
        return new Response(responseBody, { status: r.status, headers: r.headers });
      }
    }
    throw new NoRouteMatched(url, method);
  }) as unknown as FetchLike;
}

/** URL matcher helpers. */
export function pathIs(p: string, method = "GET") {
  return (url: string, init: { method?: string }) => {
    const u = new URL(url);
    return u.pathname === p && (init.method ?? "GET") === method;
  };
}

export function pathStartsWith(p: string, method = "GET") {
  return (url: string, init: { method?: string }) => {
    const u = new URL(url);
    return u.pathname.startsWith(p) && (init.method ?? "GET") === method;
  };
}
