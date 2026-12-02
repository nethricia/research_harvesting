import { describe, expect, it } from "vitest";
import { HttpClient } from "../src/http/client.js";
import { PlumxClient } from "../src/providers/plumx/client.js";
import { fakeFetch, pathIs, pathStartsWith } from "./helpers/fakeFetch.js";

const DOI = "10.1016/j.focha.2026.101340";
const BASE = "https://plu.mx/api/v1";

const ARTIFACT_BODY = {
  identifier: { doi: [{ link: "http://doi.org/" + DOI, value: DOI }] },
  bibliographic_data: { artifact_title: "T", publication_title: "J", publication_date: "2026-01-01T00:00:00" },
  plum_print_counts: { capture: { total: 8, name: "capture" }, mention: { total: 1, name: "mention" } },
  refresh_date: "30 Nov 2026",
  id: "abc123",
};

function client(routes: Parameters<typeof fakeFetch>[0]): PlumxClient {
  return new PlumxClient({ base: BASE, http: new HttpClient({ userAgent: "test", minDelayMs: 0, fetchImpl: fakeFetch(routes) }) });
}

describe("PlumxClient.artifact", () => {
  it("returns ok for a 200 body without errorCode", async () => {
    const c = client([{ match: pathIs(`/api/v1/artifact/doi/${DOI}`), respond: () => ({ status: 200, json: ARTIFACT_BODY }) }]);
    const res = await c.artifact("doi", DOI);
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") {
      expect(res.data.refresh_date).toBe("30 Nov 2026");
      expect(res.data.plum_print_counts?.mention?.total).toBe(1);
    }
  });

  it("treats HTTP 200 + errorCode NOT_FOUND as not_found (body, not status)", async () => {
    const c = client([
      {
        match: pathIs(`/api/v1/artifact/doi/${DOI}`),
        respond: () => ({ status: 200, json: { errorCode: "NOT_FOUND", isSuccess: false, httpStatus: 404, message: `${DOI} not found.` } }),
      },
    ]);
    const res = await c.artifact("doi", DOI);
    expect(res.kind).toBe("not_found");
  });

  it("encodes path-unsafe characters but keeps slashes in DOIs", () => {
    expect(PlumxClient.encodeIdPath("10.1038/nature 14539")).toBe("10.1038/nature%2014539");
    expect(PlumxClient.encodeIdPath("10.1/a?b#c")).toBe("10.1/a%3Fb%23c");
  });

  it("resolveArtifact falls back doi -> pmid -> elsevierId", async () => {
    const notFound = { errorCode: "NOT_FOUND", isSuccess: false, httpStatus: 404 };
    const c = client([
      { match: pathIs(`/api/v1/artifact/doi/${DOI}`), respond: () => ({ status: 200, json: notFound }) },
      { match: pathIs("/api/v1/artifact/pmid/26017442"), respond: () => ({ status: 200, json: ARTIFACT_BODY }) },
    ]);
    const res = await c.resolveArtifact({ doi: DOI, pmid: "26017442", elsevierId: "2-s2.0-84930630277" });
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") {
      expect(res.idType).toBe("pmid");
      expect(res.idValue).toBe("26017442");
    }
  });

  it("resolveArtifact reports not_found when every id misses", async () => {
    const notFound = { errorCode: "NOT_FOUND", isSuccess: false, httpStatus: 404 };
    const c = client([
      { match: pathStartsWith("/api/v1/artifact/"), respond: () => ({ status: 200, json: notFound }) },
    ]);
    const res = await c.resolveArtifact({ doi: DOI });
    expect(res.kind).toBe("not_found");
  });});

describe("PlumxClient evidence pagination", () => {
  it("paginates on total until exhausted", async () => {
    const rows = (n: number) => ({ id: `id-${n}`, title: { label: `t${n}` } });
    const routes = [
      {
        match: (url: string) => url.includes(`/api/v1/artifact/doi/${DOI}/metricsEvidence/news`) && new URL(url).searchParams.get("offset") === "0",
        respond: () => ({ status: 200, json: { news: { total: 5, offset: 0, page_total: 2, artifacts: [rows(0), rows(1)] } } }),
      },
      {
        match: (url: string) => url.includes(`/api/v1/artifact/doi/${DOI}/metricsEvidence/news`) && new URL(url).searchParams.get("offset") === "2",
        respond: () => ({ status: 200, json: { news: { total: 5, offset: 2, page_total: 2, artifacts: [rows(2), rows(3)] } } }),
      },
      {
        match: (url: string) => url.includes(`/api/v1/artifact/doi/${DOI}/metricsEvidence/news`) && new URL(url).searchParams.get("offset") === "4",
        respond: () => ({ status: 200, json: { news: { total: 5, offset: 4, page_total: 1, artifacts: [rows(4)] } } }),
      },
    ];
    const c = client(routes);
    const collected: string[] = [];
    for await (const row of c.evidenceAll("doi", DOI, "news", 2)) collected.push(row.id);
    expect(collected).toEqual(["id-0", "id-1", "id-2", "id-3", "id-4"]);
  });

  it("discovery with size=1 returns group totals", async () => {
    const c = client([
      {
        match: pathIs(`/api/v1/artifact/doi/${DOI}/metricsEvidence`),
        respond: () => ({
          status: 200,
          json: { news: { total: 157, artifacts: [{ id: "x" }] }, wikipedia: { total: 66, artifacts: [{ id: "y" }] } },
        }),
      },
    ]);
    const res = await c.evidenceGroups("doi", DOI);
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") {
      expect(res.data.news?.total).toBe(157);
      expect(res.data.wikipedia?.total).toBe(66);
    }
  });

  it("stops immediately when a group is empty", async () => {
    let calls = 0;
    const c = client([
      {
        match: (url: string) => url.includes(`/api/v1/artifact/doi/${DOI}/metricsEvidence/news`),
        respond: () => {
          calls++;
          return { status: 200, json: { news: { total: 0, artifacts: [] } } };
        },
      },
    ]);
    const collected: unknown[] = [];
    for await (const row of c.evidenceAll("doi", DOI, "news")) collected.push(row);
    expect(collected).toHaveLength(0);
    expect(calls).toBe(1);
  });
});
