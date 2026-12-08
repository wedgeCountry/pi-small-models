import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";

export interface Hasher {
  hash(content: string): string;
}

export const HASH_ALGORITHM = "sha256";

export const defaultHasher: Hasher = {
  hash(content: string): string {
    return createHash(HASH_ALGORITHM).update(content, "utf8").digest("hex");
  },
};

export function stampBytes(content: string, hasher: Hasher = defaultHasher): string {
  return `${HASH_ALGORITHM}:${hasher.hash(content)}`;
}

interface StampCacheEntry {
  mtimeMs: number;
  stamp: string;
}

const fileStampCache = new Map<string, StampCacheEntry>();

export async function stampFile(filePath: string, hasher: Hasher = defaultHasher): Promise<string> {
  const stat = await fs.stat(filePath);
  const cached = fileStampCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.stamp;
  const content = await fs.readFile(filePath, "utf8");
  const stamp = stampBytes(content, hasher);
  fileStampCache.set(filePath, { mtimeMs: stat.mtimeMs, stamp });
  return stamp;
}

export function clearStampCache(): void {
  fileStampCache.clear();
}
