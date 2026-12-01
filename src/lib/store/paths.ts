import { join } from "node:path";
import { CONFIG_DIR } from "../config.js";

/**
 * Filesystem layout for the event store.
 *
 * Everything is derived from a single root so tests can point at a temp
 * directory without touching the user's real config.
 */
export type StorePaths = {
  root: string;
  eventsDir: string;
  aggregatesDir: string;
  /** Legacy v0.12 surfaces. Read-only from the store's point of view. */
  legacyCacheFile: string;
  legacyPanelsDir: string;
  legacySnapshotsDir: string;
};

export function storePaths(root: string = CONFIG_DIR): StorePaths {
  return {
    root,
    eventsDir: join(root, "events"),
    aggregatesDir: join(root, "aggregates"),
    legacyCacheFile: join(root, "cache.json"),
    legacyPanelsDir: join(root, "panels"),
    legacySnapshotsDir: join(root, "snapshots"),
  };
}
