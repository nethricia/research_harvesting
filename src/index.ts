#!/usr/bin/env node
import { Command } from "commander";
import { getConfig } from "./config.js";
import { createPaths, defaultRoot, type Paths } from "./fs/paths.js";
import { StateStore } from "./fs/state.js";
import { runInit } from "./commands/init.js";
import { runManifest } from "./commands/manifest.js";
import { runPlanned } from "./commands/planned.js";
import { runStatus } from "./commands/status.js";
import { runVerify } from "./commands/verify.js";
import { runWorks } from "./pipeline/discoverWorks.js";
import { runEnrich } from "./commands/enrich.js";

const program = new Command();

interface Shared {
  paths: Paths;
  store: StateStore;
  cfg: ReturnType<typeof getConfig>;
}

function setup(): Shared {
  const root = defaultRoot();
  const paths = createPaths(root);
  const cfg = getConfig(root);
  const store = new StateStore(paths);
  store.init();
  return { paths, store, cfg };
}

function withLock<T>(store: StateStore, fn: () => Promise<T>): Promise<T> {
  store.acquireLock();
  return fn().finally(() => store.releaseLock());
}

program.name("harvest").description("Multi-source altmetrics harvester (PlumX, Altmetric, Dimensions)").version("0.1.0");

program
  .command("init")
  .description("create project directories and meta.json")
  .option("--manifest <file>", "also parse and import an author manifest")
  .option("--sheet <name>", "manifest sheet name")
  .option("--header-row <n>", "manifest header row number", (v) => Number(v))
  .action(async (opts) => {
    const { paths, store, cfg } = setup();
    runInit(paths, store);
    if (opts.manifest) {
      await runManifest(paths, store, {
        file: opts.manifest,
        sheet: opts.sheet ?? cfg.MANIFEST_SHEET,
        headerRow: opts.headerRow ?? cfg.MANIFEST_HEADER_ROW,
      });
    }
  });

program
  .command("verify")
  .description("check one known DOI per provider; capture fixtures (Phase 0)")
  .option("--provider <name>", "limit to one provider", (v, acc: string[] = []) => acc.concat(v), [])
  .option("--doi <doi>", "identifier used for the check")
  .option("--orcid <orcid>", "ORCID used for the scopus/orcid checks")
  .option("--no-save-fixtures", "do not write fixture files")
  .action(async (opts) => {
    const { paths, cfg } = setup();
    await runVerify(paths, cfg, {
      providers: opts.provider.length > 0 ? opts.provider : undefined,
      doi: opts.doi,
      orcid: opts.orcid,
      saveFixtures: opts.saveFixtures !== false,
    });
  });

program
  .command("works")
  .description("discover works per author via ORCID + Scopus (Phase 2)")
  .option("--author <key>", "author_key or 'all'", "all")
  .option("--document-types <types>", "article | article,review | all")
  .action(async (opts) => {
    const { paths, store, cfg } = setup();
    await withLock(store, async () => {
      await runWorks(paths, store, cfg, {
        author: opts.author,
        documentTypes: opts.documentTypes,
      });
    });
  });

program
  .command("enrich")
  .description("harvest provider metrics/mentions for discovered works (Phase 3-6)")
  .requiredOption("--provider <name>", "plumx | altmetric | dimensions")
  .option("--author <key>", "limit to one author_key", "all")
  .option("--limit <n>", "max works per run (testing)", (v) => Number(v))
  .option("--force", "ignore freshness and refetch")
  .action(async (opts) => {
    const { paths, store, cfg } = setup();
    await withLock(store, async () => {
      await runEnrich(paths, store, cfg, {
        provider: opts.provider,
        author: opts.author,
        resume: true,
        force: opts.force === true,
        limit: opts.limit,
      });
    });
  });

program
  .command("manifest")
  .description("parse the author manifest into state + report CSV")
  .option("--file <file>", "workbook path", (v) => v)
  .option("--sheet <name>", "sheet name")
  .option("--header-row <n>", "header row number", (v) => Number(v))
  .action(async (opts) => {
    const { paths, store, cfg } = setup();
    withLock(store, async () => {
      await runManifest(paths, store, {
        file: opts.file ?? cfg.MANIFEST_FILE,
        sheet: opts.sheet ?? cfg.MANIFEST_SHEET,
        headerRow: opts.headerRow ?? cfg.MANIFEST_HEADER_ROW,
      });
    });
  });

for (const cmd of ["export", "coverage", "compact"]) {
  program
    .command(cmd)
    .description(`(planned) ${cmd}`)
    .action(() => {
      const { paths, store } = setup();
      runPlanned(paths, store, cmd);
    });
}

program
  .command("status")
  .description("show state summary")
  .action(() => {
    const { paths, store } = setup();
    runStatus(paths, store);
  });

program.parseAsync(process.argv).catch((err) => {
  console.error("error:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
