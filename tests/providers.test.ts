import { describe, expect, it } from "vitest";
import { HttpClient } from "../src/http/client.js";
import { AltmetricClient } from "../src/providers/altmetric/client.js";
import { DimensionsClient } from "../src/providers/dimensions/client.js";
import { fakeFetch, pathStartsWith, type FakeRoute } from "./helpers/fakeFetch.js";

const DOI = "10.1038/nature14539";

describe("AltmetricClient", () => {
  it("returns counts when authorised", async () => {
    const c = new AltmetricClient({
      key: "k",
      http: new HttpClient({
        userAgent: "test",
        minDelayMs: 0,
        fetchImpl: fakeFetch([
          { match: pathStartsWith(`/v1/doi/${DOI}`), respond: () => ({ status: 200, json: { score: 12.5, altmetric_id: 1, doi: DOI } }) },
        ]),
      }),
    });
    const res = await c.counts("doi", DOI);
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") expect(res.data.score).toBe(12.5);
  });

  it("returns not_found on 404 and forbidden on 403 for fetch", async () => {
    const c = new AltmetricClient({
      key: "k",
      http: new HttpClient({
        userAgent: "test",
        minDelayMs: 0,
        fetchImpl: fakeFetch([
          { match: pathStartsWith(`/v1/doi/${DOI}`), respond: () => ({ status: 404, text: "Not found" }) },
          { match: pathStartsWith(`/v1/fetch/doi/${DOI}`), respond: () => ({ status: 403, text: "counts only" }) },
        ]),
      }),
    });
    expect((await c.counts("doi", DOI)).kind).toBe("not_found");
    const posts = await c.posts("doi", DOI);
    expect(posts.kind).toBe("forbidden");
  });

  it("reports missing_key without a key", async () => {
    const c = new AltmetricClient({ http: new HttpClient({ userAgent: "t", fetchImpl: fakeFetch([]) }) });
    expect((await c.counts("doi", DOI)).kind).toBe("missing_key");
  });
});

describe("DimensionsClient", () => {
  const dsl = "search publications";

  it("authenticates then queries the analytics surface", async () => {
    const c = new DimensionsClient({
      key: "k",
      mode: "analytics",
      baseAnalytics: "https://app.dimensions.ai",
      baseCris: "https://cris-api.dimensions.ai",
      http: new HttpClient({
        userAgent: "test",
        minDelayMs: 0,
        fetchImpl: fakeFetch([
          { match: pathStartsWith("/api/auth", "POST"), respond: () => ({ status: 200, json: { token: "tok" } }) },
          { match: pathStartsWith("/api/dsl/v2", "POST"), respond: () => ({ status: 200, json: { publications: [{ id: "pub.1" }] } }) },
        ]),
      }),
    });
    const res = await c.query(dsl);
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") {
      expect(res.base).toBe("https://app.dimensions.ai");
      expect(res.data.publications).toHaveLength(1);
    }
  });

  it("falls back to cris on 401 from analytics", async () => {
    const c = new DimensionsClient({
      key: "k",
      mode: "auto",
      baseAnalytics: "https://app.dimensions.ai",
      baseCris: "https://cris-api.dimensions.ai",
      http: new HttpClient({
        userAgent: "test",
        minDelayMs: 0,
        fetchImpl: fakeFetch([
          { match: (u) => u.startsWith("https://app.dimensions.ai/api/auth"), respond: () => ({ status: 401, text: "no" }) },
          { match: (u) => u.startsWith("https://cris-api.dimensions.ai/api/auth"), respond: () => ({ status: 200, json: { token: "tok2" } }) },
          { match: (u) => u.startsWith("https://cris-api.dimensions.ai/api/dsl/v2"), respond: () => ({ status: 200, json: { publications: [] } }) },
        ]),
      }),
    });
    const res = await c.query(dsl);
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") expect(res.base).toBe("https://cris-api.dimensions.ai");
  });

  it("reports missing_key without a key", async () => {
    const c = new DimensionsClient({
      mode: "auto",
      baseAnalytics: "https://app.dimensions.ai",
      baseCris: "https://cris-api.dimensions.ai",
      http: new HttpClient({ userAgent: "t", fetchImpl: fakeFetch([]) }),
    });
    expect((await c.query(dsl)).kind).toBe("missing_key");
  });

  it("builds a DOI batch query", async () => {
    let seen = "";
    const c = new DimensionsClient({
      key: "k",
      mode: "analytics",
      baseAnalytics: "https://app.dimensions.ai",
      baseCris: "https://cris-api.dimensions.ai",
      http: new HttpClient({
        userAgent: "test",
        minDelayMs: 0,
        fetchImpl: fakeFetch([
          { match: pathStartsWith("/api/auth", "POST"), respond: () => ({ status: 200, json: { token: "tok" } }) },
          {
            match: pathStartsWith("/api/dsl/v2", "POST"),
            respond: (url: string, init: { method?: string; body?: string }) => {
              void url;
              seen = String(init.body);
              return { status: 200, json: { publications: [] } };
            },
          },
        ]),
      }),
    });
    await c.publicationsByDois(["10.1/a", "10.2/b"]);
    expect(seen).toContain('doi in ["10.1/a", "10.2/b"]');
  });
});
