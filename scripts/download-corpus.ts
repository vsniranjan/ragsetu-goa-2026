import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { resolve } from "node:path";
import { corpusDirectory } from "./lib/corpus";

const files = ["hinval.parquet", "malval.parquet"] as const;
const baseUrl = "https://huggingface.co/datasets/ai4bharat/MSMARCO-XI/resolve/main/validation";

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

async function download(name: (typeof files)[number]): Promise<{ name: string; bytes: number; sha256: string }> {
  const destination = resolve(corpusDirectory, name);
  const partial = `${destination}.part`;
  const existingBytes = existsSync(partial) ? (await stat(partial)).size : 0;
  const response = await fetch(`${baseUrl}/${name}?download=true`, {
    headers: existingBytes > 0 ? { range: `bytes=${existingBytes}-` } : undefined,
    redirect: "follow",
  });
  if (!response.ok || !response.body) throw new Error(`Dataset download ${name} failed with HTTP ${response.status}.`);
  const append = response.status === 206 && existingBytes > 0;
  await pipeline(
    Readable.fromWeb(response.body as NodeReadableStream),
    createWriteStream(partial, { flags: append ? "a" : "w" }),
  );
  const bytes = (await stat(partial)).size;
  if (bytes < 100_000_000) throw new Error(`${name} is unexpectedly small (${bytes} bytes).`);
  await rename(partial, destination);
  return { name, bytes, sha256: await sha256(destination) };
}

await mkdir(corpusDirectory, { recursive: true });
const downloaded = [];
for (const file of files) {
  const destination = resolve(corpusDirectory, file);
  if (existsSync(destination) && (await stat(destination)).size > 100_000_000) {
    downloaded.push({ name: file, bytes: (await stat(destination)).size, sha256: await sha256(destination) });
  } else {
    console.log(`Downloading ${file}...`);
    downloaded.push(await download(file));
  }
}
await writeFile(
  resolve(corpusDirectory, "download-manifest.json"),
  `${JSON.stringify({ source: "ai4bharat/MSMARCO-XI", revision: "main", files: downloaded }, null, 2)}\n`,
  "utf8",
);
console.log(JSON.stringify(downloaded, null, 2));
