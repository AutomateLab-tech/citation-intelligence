#!/usr/bin/env node
// One-shot importer: v0.12 JSON storage -> append-only event log.
//
// Idempotent. Legacy files are read-only from here; nothing is deleted.
// Run after `npm run build` (or via `npm run migrate`).

import { migrateLegacy } from "../lib/store/migrate.js";
import { EventStore } from "../lib/store/index.js";
import { log } from "../lib/log.js";

const root = process.env.CITATION_CONFIG_DIR;

try {
  const report = await migrateLegacy(root ? { root } : {});
  const store = await EventStore.open(root ? { root } : {});

  process.stdout.write(
    `${JSON.stringify(
      {
        root: store.root,
        imported: {
          cache: report.cacheRuns,
          snapshots: report.snapshotRuns,
        },
        already_present: report.alreadyPresent,
        skipped_files: report.skippedFiles,
        files_read: report.filesRead,
        warnings: report.warnings,
        store: store.stats(),
      },
      null,
      2,
    )}\n`,
  );
} catch (error) {
  log.error("migrate failed", {
    message: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
}
