import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { QdrantClient, type Schemas } from "@qdrant/js-client-rest";
import { chunkPassage } from "../shared/chunking";
import { corpusParentId, hindiPath, malayalamPath, readAlignedRows } from "./lib/corpus";
import { loadLocalConfiguration, requiredEnvironment } from "./lib/config";

const MAX_POINTS = 180_000;
const BATCH_SIZE = 64;
const DEFAULT_ROW_LIMIT = 15_000;

function deterministicUuid(value: string): string {
  const bytes = createHash("sha256").update(value).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

loadLocalConfiguration();
if (!existsSync(hindiPath) || !existsSync(malayalamPath)) {
  throw new Error("Corpus files are missing. Run npm run corpus:download first.");
}

const qdrantUrl = requiredEnvironment("QDRANT_URL");
const qdrantApiKey = requiredEnvironment("QDRANT_API_KEY");
const alias = process.env.QDRANT_COLLECTION_ALIAS?.trim() || "msmarco_xi_current";
const version = process.env.CORPUS_VERSION?.trim() || "msmarco-xi-validation-hash15k-v1";
const rowLimit = Number.parseInt(process.env.CORPUS_ROW_LIMIT?.trim() || String(DEFAULT_ROW_LIMIT), 10);
if (!Number.isInteger(rowLimit) || rowLimit < 1) throw new Error("CORPUS_ROW_LIMIT must be a positive integer.");
const collection = version.replaceAll(/[^a-zA-Z0-9_-]/gu, "_");
const client = new QdrantClient({ url: qdrantUrl, apiKey: qdrantApiKey, timeout: 60_000 });

const rows = await readAlignedRows({ limit: rowLimit, hashOrder: true });
let plannedPoints = 0;
for (const row of rows) {
  for (let passageIndex = 0; passageIndex < row.englishPassages.length; passageIndex += 1) {
    plannedPoints += chunkPassage(row.englishPassages[passageIndex]!, corpusParentId(row, passageIndex)).length;
  }
}
if (plannedPoints > MAX_POINTS) {
  throw new Error(`Planned corpus has ${plannedPoints} points, exceeding the explicit ${MAX_POINTS}-point safety cap.`);
}

const collections = await client.getCollections();
if (!collections.collections.some((item) => item.name === collection)) {
  await client.createCollection(collection, {
    vectors: { dense_vector: { size: 384, distance: "Cosine", on_disk: true } },
    sparse_vectors: { bm25_sparse_vector: { modifier: "idf" } },
    hnsw_config: { on_disk: true },
    on_disk_payload: true,
    quantization_config: { scalar: { type: "int8", quantile: 0.99, always_ram: false } },
  });
}

const existingIds = new Set<string>();
let scrollOffset: Schemas["ExtendedPointId"] | undefined;
do {
  const page = await client.scroll(collection, {
    limit: 10_000,
    offset: scrollOffset,
    with_payload: false,
    with_vector: false,
  });
  for (const point of page.points) existingIds.add(String(point.id));
  scrollOffset = page.next_page_offset && typeof page.next_page_offset !== "object"
    ? page.next_page_offset
    : undefined;
} while (scrollOffset !== undefined);

const expectedIds = new Set<string>();
let visited = 0;
let completed = 0;
let batch: Schemas["PointStruct"][] = [];

async function flush(): Promise<void> {
  if (!Array.isArray(batch) || batch.length === 0) return;
  await client.upsert(collection, { wait: true, points: batch });
  completed += batch.length;
  if (completed % 1_024 === 0 || completed === plannedPoints) console.log(`Indexed ${completed}/${plannedPoints} points`);
  batch = [];
}

for (const row of rows) {
  for (let passageIndex = 0; passageIndex < row.englishPassages.length; passageIndex += 1) {
    const parentId = corpusParentId(row, passageIndex);
    const englishText = row.englishPassages[passageIndex]!.trim();
    const hindiText = row.hindiPassages[passageIndex]!.trim();
    const malayalamText = row.malayalamPassages[passageIndex]!.trim();
    if (!englishText || !hindiText || !malayalamText) throw new Error(`Empty aligned passage at ${parentId}.`);

    for (const chunk of chunkPassage(englishText, parentId)) {
      visited += 1;
      if (visited > MAX_POINTS) throw new Error(`Corpus exceeds the explicit ${MAX_POINTS}-point safety cap.`);
      const pointId = deterministicUuid(`${version}:${chunk.id}`);
      if (expectedIds.has(pointId)) throw new Error(`Deterministic point ID collision for ${chunk.id}.`);
      expectedIds.add(pointId);
      if (existingIds.has(pointId)) {
        completed += 1;
        continue;
      }
      batch.push({
        id: pointId,
        vector: {
          dense_vector: { text: chunk.text, model: "sentence-transformers/all-minilm-l6-v2" },
          bm25_sparse_vector: { text: chunk.text, model: "qdrant/bm25" },
        },
        payload: {
          corpus_version: version,
          parent_id: parentId,
          chunk_id: chunk.id,
          chunk_kind: chunk.kind,
          source_row_id: row.sourceRowId,
          passage_index: passageIndex,
          english_text: englishText,
          hindi_text: hindiText,
          malayalam_text: malayalamText,
          english_chunk: chunk.text,
          start_token: chunk.startToken,
          end_token: chunk.endToken,
        },
      });
      if (batch.length >= BATCH_SIZE) await flush();
    }
  }
}
await flush();

const obsoleteIds = [...existingIds].filter((id) => !expectedIds.has(id));
for (let offset = 0; offset < obsoleteIds.length; offset += 1_000) {
  await client.delete(collection, { wait: true, points: obsoleteIds.slice(offset, offset + 1_000) });
}
if (obsoleteIds.length > 0) console.log(`Removed ${obsoleteIds.length} obsolete points`);

const finalCount = (await client.count(collection, { exact: true })).count;
if (finalCount !== visited) throw new Error(`Collection count ${finalCount} does not match deterministic corpus count ${visited}.`);

const aliases = await client.getAliases();
const current = aliases.aliases.find((item) => item.alias_name === alias);
const actions: Parameters<typeof client.updateCollectionAliases>[0]["actions"] = [];
if (current && current.collection_name !== collection) actions.push({ delete_alias: { alias_name: alias } });
if (!current || current.collection_name !== collection) actions.push({ create_alias: { collection_name: collection, alias_name: alias } });
if (actions.length > 0) await client.updateCollectionAliases({ actions });

console.log(
  JSON.stringify(
    { collection, alias, points: finalCount, rows: rows.length, rowLimit, corpusVersion: version },
    null,
    2,
  ),
);
