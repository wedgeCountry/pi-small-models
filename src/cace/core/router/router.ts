import { extname } from "node:path";
import type { Profile } from "./profile.ts";

const byExtension = new Map<string, Profile>();

export function registerProfile(profile: Profile): void {
  for (const ext of profile.extensions) {
    const key = ext.toLowerCase();
    if (!byExtension.has(key)) byExtension.set(key, profile);
  }
}

export function routeFile(file: string): Profile | undefined {
  return byExtension.get(extname(file).toLowerCase());
}

export function clearProfiles(): void {
  byExtension.clear();
}
