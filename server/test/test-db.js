import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function createTestDatabaseDirectory() {
  return mkdtempSync(path.join(os.tmpdir(), 'firstminute-test-db-'));
}

export function removeTestDatabaseDirectory(directory) {
  rmSync(directory, { recursive: true, force: true });
}
