import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseManifest } from "../src/manifest/parse.js";

let dir: string;
let file: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "harvest-manifest-"));
  file = path.join(dir, "Daftar_Guru_Besar_UNPAD (2).xlsx");
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Top 2% Scientists 2026");
  ws.addRow(["DAFTAR 19 PENELITI UNPAD - WORLD'S TOP 2% SCIENTIST 2026"]);
  ws.addRow(["Sumber Data: Pemeringkatan World's Top 2% Scientist 2026 (Stanford University / Elsevier)"]);
  ws.addRow([]);
  ws.addRow(["No.", "Nama Peneliti / Dosen", "Fakultas", "Status Jabatan", "Scopus ID", "Link Profil Scopus", "ORCID ID"]);
  ws.addRow([1, "Prof. A", "Fak A", "Guru Besar Aktif", "55520893400", "Profil Scopus (55520893400)", "0000-0002-5985-6909"]);
  ws.addRow([2, "Prof. B", "Fak B", "Dosen / Peneliti", "57223869300", "Profil Scopus (57223869300)", "0000-0001-5894-116X"]);
  ws.addRow([3, "Prof. C", "Fak A", "Dosen / Peneliti", "", "Profil Scopus (57192296751)", ""]);
  ws.addRow([4, "Prof. D", "Fak C", "Dosen / Peneliti", "", "", ""]);
  ws.addRow([5, "Prof. E", "Fak B", "Dosen / Peneliti", "23008380400", "", "0000-0002-0000-0000"]);
  ws.addRow([6, "Prof. A (dup)", "Fak A", "Guru Besar Aktif", "55520893400", "", ""]);
  await wb.xlsx.writeFile(file);
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("parseManifest", () => {
  it("auto-detects the header row and maps columns", async () => {
    const res = await parseManifest({ file });
    expect(res.headerRow).toBe(4);
    expect(res.sheet).toBe("Top 2% Scientists 2026");
    expect(res.columns.scopus_author_id).toBe(5);
    expect(res.columns.orcid).toBe(7);
    expect(res.columns.display_name).toBe(2);
    expect(res.columns.fakultas).toBe(3);
    expect(res.columns.status_jabatan).toBe(4);
    expect(res.columns.manifest_no).toBe(1);
  });

  it("produces 3 valid, 1 skipped, 1 invalid, 1 conflict", async () => {
    const res = await parseManifest({ file });
    expect(res.stats).toEqual({ valid: 3, skipped: 1, invalid: 1, conflict: 1 });
  });

  it("normalises ids and builds stable author keys", async () => {
    const res = await parseManifest({ file });
    const a = res.authors[0];
    expect(a.author_key).toBe("scopus_55520893400");
    expect(a.orcid).toBe("0000-0002-5985-6909");
    expect(a.fakultas).toBe("Fak A");
    expect(a.manifest_no).toBe(1);
    expect(a.source_row).toBe(5);
    expect(res.authors[1].orcid).toBe("0000-0001-5894-116X"); // X checksum preserved
  });

  it("recovers the Scopus ID from the profile-link column when the ID cell is empty", async () => {
    const res = await parseManifest({ file });
    const c = res.authors.find((a) => a.display_name === "Prof. C");
    expect(c?.scopus_author_id).toBe("57192296751");
    expect(c?.author_key).toBe("scopus_57192296751");
  });

  it("flags invalid checksums and duplicates without dropping earlier rows", async () => {
    const res = await parseManifest({ file });
    const invalid = res.report.find((r) => r.status === "invalid");
    expect(invalid?.message).toContain("checksum");
    const conflict = res.report.find((r) => r.status === "conflict");
    expect(conflict?.message).toContain("duplicate");
    expect(res.authors.filter((a) => a.scopus_author_id === "55520893400")).toHaveLength(1);
  });

  it("throws when the requested sheet is missing", async () => {
    await expect(parseManifest({ file, sheet: "Nope" })).rejects.toThrow(/not found/);
  });
});
