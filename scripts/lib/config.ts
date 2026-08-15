import { existsSync } from "node:fs";
import { resolve } from "node:path";

export function loadLocalConfiguration(): void {
  const localFile = resolve(".dev.vars");
  if (existsSync(localFile)) process.loadEnvFile(localFile);
}

export function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}.`);
  return value;
}

