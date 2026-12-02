import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import dotenv from "dotenv";

const Bool = z
  .string()
  .transform((v) => ["1", "true", "yes", "on"].includes(v.trim().toLowerCase()))
  .default("true");

const Tier = z.enum(["auto", "full", "counts"]).default("auto");
const DimsApi = z.enum(["auto", "analytics", "cris"]).default("auto");
const DocTypes = z.enum(["article", "article,review", "all"]).default("article");

const EnvSchema = z.object({
  ELS_API_KEY: z.string().optional().default(""),
  ELS_INST_TOKEN: z.string().optional().default(""),
  ALTMETRIC_KEY: z.string().optional().default(""),
  ALTMETRIC_TIER: Tier,
  DIMENSIONS_KEY: z.string().optional().default(""),
  DIMENSIONS_API: DimsApi,
  DIMENSIONS_BASE_ANALYTICS: z.string().default("https://app.dimensions.ai"),
  DIMENSIONS_BASE_CRIS: z.string().default("https://cris-api.dimensions.ai"),
  DOCUMENT_TYPES: DocTypes,
  PLUMX_BASE: z.string().default("https://plu.mx/api/v1"),
  // Politeness: minimum delay between request STARTS per provider (ms).
  PLUMX_DELAY_MS: z.coerce.number().int().nonnegative().default(1200),
  ALTMETRIC_DELAY_MS: z.coerce.number().int().nonnegative().default(1500),
  DIMENSIONS_DELAY_MS: z.coerce.number().int().nonnegative().default(2500),
  SCOPUS_DELAY_MS: z.coerce.number().int().nonnegative().default(700),
  // Human-like variance and rest pattern (shared by all providers).
  HTTP_JITTER_MS: z.coerce.number().int().nonnegative().default(800),
  HTTP_REST_EVERY: z.coerce.number().int().nonnegative().default(30),
  HTTP_REST_MS: z.coerce.number().int().nonnegative().default(8000),
  HTTP_REST_JITTER_MS: z.coerce.number().int().nonnegative().default(7000),
  DIMENSIONS_BATCH_SIZE: z.coerce.number().int().positive().default(50),
  REFRESH_DAYS: z.coerce.number().int().nonnegative().default(7),
  RAW_KEEP: z.coerce.number().int().positive().default(2),
  USER_AGENT: z
    .string()
    .default("ResearchHarvester/0.1 (academic dissertation; contact not set)"),
  PLUMX_ENABLED: Bool,
  ALTMETRIC_ENABLED: Bool,
  DIMENSIONS_ENABLED: Bool,
  // Manifest defaults (confirmed UNPAD workbook)
  MANIFEST_FILE: z.string().default("Daftar_Guru_Besar_UNPAD (2).xlsx"),
  MANIFEST_SHEET: z.string().default("Top 2% Scientists 2026"),
  MANIFEST_HEADER_ROW: z.coerce.number().int().positive().default(4),
  // Verify defaults
  VERIFY_DOI: z.string().default("10.1038/nature14539"),
  VERIFY_ORCID: z.string().default("0000-0002-1825-0097"),
});

export type Config = z.infer<typeof EnvSchema>;

let cached: Config | null = null;

/**
 * Load configuration: `config.env` in the project root (when present) merged over
 * process.env, validated with zod. Results are memoized.
 */
export function getConfig(root: string = process.cwd()): Config {
  if (cached) return cached;
  const envFile = path.join(root, "config.env");
  if (fs.existsSync(envFile)) {
    dotenv.config({ path: envFile, override: false });
  }
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }
  cached = parsed.data;
  return cached;
}

/** Test helper: drop the memoized config. */
export function resetConfig(): void {
  cached = null;
}
