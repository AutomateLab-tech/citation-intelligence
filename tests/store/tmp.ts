import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const created: string[] = [];

/** Create an isolated config root. Call `cleanupRoots()` in `afterAll`. */
export async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "citation-store-"));
  created.push(dir);
  return dir;
}

export async function cleanupRoots(): Promise<void> {
  await Promise.all(
    created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
}
