import { describe, expect, it } from "vitest";
import {
  canonicalUrl,
  normaliseDoi,
  orcidChecksumValid,
  parseOrcid,
  parseScopusAuthorId,
} from "../src/util/normalise.js";

describe("normaliseDoi", () => {
  it("lowercases and strips prefixes", () => {
    expect(normaliseDoi("10.1038/Nature14539")).toBe("10.1038/nature14539");
    expect(normaliseDoi("https://doi.org/10.1038/nature14539")).toBe("10.1038/nature14539");
    expect(normaliseDoi("http://dx.doi.org/10.1038/nature14539")).toBe("10.1038/nature14539");
    expect(normaliseDoi("doi:10.1038/nature14539")).toBe("10.1038/nature14539");
    expect(normaliseDoi("info:doi/10.1038/nature14539")).toBe("10.1038/nature14539");
  });

  it("decodes %2F and strips trailing period", () => {
    expect(normaliseDoi("10.1038%2Fnature14539")).toBe("10.1038/nature14539");
    expect(normaliseDoi("10.1016/j.focha.2026.101340.")).toBe("10.1016/j.focha.2026.101340");
  });

  it("returns null for empty input", () => {
    expect(normaliseDoi("")).toBeNull();
    expect(normaliseDoi(null)).toBeNull();
    expect(normaliseDoi("   ")).toBeNull();
  });
});

describe("orcid", () => {
  it("validates checksums", () => {
    expect(orcidChecksumValid("0000-0002-1825-0097")).toBe(true);
    expect(orcidChecksumValid("0000-0001-5894-116X")).toBe(true);
    expect(orcidChecksumValid("0000-0002-0000-0000")).toBe(false);
  });

  it("parses bare, dashed, and URL forms", () => {
    expect(parseOrcid("0000-0002-1825-0097")).toMatchObject({ ok: true, value: "0000-0002-1825-0097" });
    expect(parseOrcid("https://orcid.org/0000-0002-1825-0097")).toMatchObject({ ok: true, value: "0000-0002-1825-0097" });
    expect(parseOrcid("orcid.org/0000-0002-1825-0097")).toMatchObject({ ok: true, value: "0000-0002-1825-0097" });
  });

  it("rejects bad checksum with a clear error", () => {
    const r = parseOrcid("0000-0002-0000-0000");
    expect(r.ok).toBe(false);
    expect(r.error).toBe("checksum");
    expect(parseOrcid("not-an-orcid").error).toBe("format");
    expect(parseOrcid("").error).toBe("empty");
  });
});

describe("scopus author id", () => {
  it("accepts 9-11 digit ids and strips prefixes", () => {
    expect(parseScopusAuthorId("57214272235")).toBe("57214272235");
    expect(parseScopusAuthorId("AUTHOR_ID:57214272235")).toBe("57214272235");
    expect(parseScopusAuthorId(" 9244834900 ")).toBe("9244834900");
  });

  it("rejects too short/long or non-numeric", () => {
    expect(parseScopusAuthorId("12345")).toBeNull();
    expect(parseScopusAuthorId("12345678901234")).toBeNull();
    expect(parseScopusAuthorId("abc")).toBeNull();
    expect(parseScopusAuthorId("")).toBeNull();
  });
});

describe("canonicalUrl", () => {
  it("strips www, tracking params, and fragments", () => {
    expect(canonicalUrl("https://www.Example.com/a/b?utm_source=x&id=1#frag")).toBe("https://example.com/a/b?id=1");
    expect(canonicalUrl("https://example.com/a/?fbclid=1")).toBe("https://example.com/a");
    expect(canonicalUrl("https://example.com/a?ref=news")).toBe("https://example.com/a");
  });

  it("returns null for non-http or invalid URLs", () => {
    expect(canonicalUrl("javascript:alert(1)")).toBeNull();
    expect(canonicalUrl("not a url")).toBeNull();
    expect(canonicalUrl("")).toBeNull();
  });

  it("keeps the root trailing slash", () => {
    expect(canonicalUrl("https://example.com/")).toBe("https://example.com/");
  });
});
