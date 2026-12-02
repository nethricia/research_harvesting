import { describe, expect, it } from "vitest";
import { HttpClient } from "../src/http/client.js";
import { fakeFetch } from "./helpers/fakeFetch.js";

function stampingFetch(calls: number[]) {
  return fakeFetch([
    { match: () => true, respond: (url) => { calls.push(Date.now()); void url; return { status: 200, json: {} }; } },
  ]) as unknown as typeof fetch;
}

describe("HttpClient politeness", () => {
  it("waits at least minDelayMs between request starts (serial)", async () => {
    const calls: number[] = [];
    const client = new HttpClient({
      userAgent: "test",
      minDelayMs: 120,
      jitterMs: 0,
      fetchImpl: stampingFetch(calls),
    });
    await Promise.all([client.get("https://x/1"), client.get("https://x/2"), client.get("https://x/3")]);
    expect(calls).toHaveLength(3);
    // serial execution: strictly increasing starts
    expect(calls[0] <= calls[1] && calls[1] <= calls[2]).toBe(true);
    // at least two full gaps of >=120ms
    const minGap = Math.min(calls[1] - calls[0], calls[2] - calls[1]);
    expect(minGap).toBeGreaterThanOrEqual(120);
  }, 10_000);

  it("takes a longer rest after restEvery requests", async () => {
    const calls: number[] = [];
    const client = new HttpClient({
      userAgent: "test",
      minDelayMs: 40,
      jitterMs: 0,
      restEvery: 3,
      restMs: 150,
      restJitterMs: 0,
      fetchImpl: stampingFetch(calls),
    });
    for (let i = 1; i <= 4; i++) await client.get(`https://x/${i}`);
    expect(calls).toHaveLength(4);
    const gaps = [calls[1] - calls[0], calls[2] - calls[1], calls[3] - calls[2]];
    // the third gap follows request #3 -> should include the rest
    expect(gaps[2]).toBeGreaterThanOrEqual(150);
  }, 10_000);

  it("slows down adaptively after a 429 and honours Retry-After", async () => {
    const calls: number[] = [];
    let n = 0;
    const impl = fakeFetch([
      {
        match: () => true,
        respond: () => {
          calls.push(Date.now());
          n++;
          return n === 1
            ? { status: 429, json: {}, headers: { "retry-after": "1" } }
            : { status: 200, json: {} };
        },
      },
    ]) as unknown as typeof fetch;
    const client = new HttpClient({ userAgent: "t", minDelayMs: 10, jitterMs: 0, fetchImpl: impl });
    const res = await client.get("https://x/1");
    expect(res.status).toBe(200);
    expect(n).toBe(2);
    const gap = calls[1] - calls[0];
    // Retry-After: 1s must be honoured (>= 1000ms), and the interval scaled up
    expect(gap).toBeGreaterThanOrEqual(1000);
    // subsequent requests keep the elevated interval (x1.5 of 10ms + epsilon)
    await client.get("https://x/2");
    expect(client.intervalScale).toBeGreaterThan(1);
  }, 15_000);

  it("recovers toward x1 after sustained success", async () => {
    const impl = fakeFetch([
      { match: () => true, respond: () => ({ status: 200, json: {} }) },
    ]) as unknown as typeof fetch;
    const client = new HttpClient({ userAgent: "t", minDelayMs: 0, jitterMs: 0, fetchImpl: impl });
    client.intervalScale = 4;
    for (let i = 0; i < 30; i++) await client.get(`https://x/${i}`);
    expect(client.intervalScale).toBe(1);
  }, 15_000);
});
