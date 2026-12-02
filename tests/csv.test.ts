import { describe, expect, it } from "vitest";
import { toCsv, writeCsv } from "../src/util/csv.js";
import { doctypeFilter } from "../src/providers/scopus/client.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("toCsv", () => {
  it("quotes commas, quotes and newlines", () => {
    const csv = toCsv([{ a: 'he said "hi", twice', b: "line1\nline2", c: "plain" }], { bom: false });
    expect(csv).toContain('"he said ""hi"", twice"');
    expect(csv).toContain('"line1\nline2"');
    expect(csv.split("\n")[0]).toBe("a,b,c");
  });

  it("prepends a BOM by default and omits it with bom:false", () => {
    expect(toCsv([{ a: 1 }]).charCodeAt(0)).toBe(0xfeff);
    expect(toCsv([{ a: 1 }], { bom: false }).charCodeAt(0)).toBe("a".charCodeAt(0));
  });

  it("writes a file with the requested column order", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harvest-csv-"));
    const file = path.join(dir, "t.csv");
    writeCsv(file, [{ b: 2, a: 1 }], { columns: ["a", "b"], bom: false });
    expect(fs.readFileSync(file, "utf8")).toBe("a,b\n1,2\n");
  });
});

describe("doctypeFilter", () => {
  it("maps article to ar + articles in press", () => {
    expect(doctypeFilter("article")).toBe("DOCTYPE(ar) OR PUBSTAGE(aip)");
  });

  it("maps article,review to ar + re + aip", () => {
    expect(doctypeFilter("article,review")).toBe("DOCTYPE(ar) OR DOCTYPE(re) OR PUBSTAGE(aip)");
  });

  it("returns an empty filter for all", () => {
    expect(doctypeFilter("all")).toBe("");
  });
});
