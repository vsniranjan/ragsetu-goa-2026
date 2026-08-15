import { DuckDBInstance } from "@duckdb/node-api";
import { resolve } from "node:path";
import { z } from "zod";

export const corpusDirectory = resolve(".data/corpus");
export const hindiPath = resolve(corpusDirectory, "hinval.parquet");
export const malayalamPath = resolve(corpusDirectory, "malval.parquet");

const alignedRowSchema = z
  .object({
    source_row_id: z.union([z.string(), z.number(), z.bigint()]).transform(String),
    query_id: z.union([z.string(), z.number(), z.bigint()]).transform(String),
    query_id_occurrences: z.number().int().positive(),
    english_passages_json: z.string().transform((value) => z.array(z.string()).parse(JSON.parse(value))),
    hindi_passages_json: z.string().transform((value) => z.array(z.string()).parse(JSON.parse(value))),
    malayalam_passages_json: z.string().transform((value) => z.array(z.string()).parse(JSON.parse(value))),
  })
  .strict();

export interface AlignedCorpusRow {
  sourceRowId: string;
  queryId: string;
  queryIdOccurrences: number;
  englishPassages: string[];
  hindiPassages: string[];
  malayalamPassages: string[];
}

export interface AlignedCorpusOptions {
  limit?: number;
  hashOrder?: boolean;
}

export interface BenchmarkCandidate {
  queryId: string;
  sourceRowId: string;
  queryIdOccurrences: number;
  englishQuery: string;
  hindiQuery: string;
  malayalamQuery: string;
  selectedPassageIndexes: number[];
}

export function corpusParentId(
  row: Pick<AlignedCorpusRow, "queryId" | "queryIdOccurrences" | "sourceRowId">,
  passageIndex: number,
): string {
  const rowDisambiguator = row.queryIdOccurrences > 1 ? `@row${row.sourceRowId}` : "";
  return `${row.queryId}${rowDisambiguator}:${passageIndex}`;
}

function sqlPath(path: string): string {
  return `'${path.replaceAll("'", "''")}'`;
}

export async function readAlignedRows(options: AlignedCorpusOptions = {}): Promise<AlignedCorpusRow[]> {
  if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1)) {
    throw new Error("Aligned corpus limit must be a positive integer.");
  }
  const orderBy = options.hashOrder ? "hash(h.query_id), h.file_row_number" : "h.file_row_number";
  const limit = options.limit === undefined ? "" : `LIMIT ${options.limit}`;
  const instance = await DuckDBInstance.create(":memory:", { threads: "4" });
  const connection = await instance.connect();
  try {
    const reader = await connection.runAndReadAll(`
      SELECT
        (h.file_row_number + 1)::VARCHAR AS source_row_id,
        h.query_id::VARCHAR AS query_id,
        count(*) OVER (PARTITION BY h.query_id)::INTEGER AS query_id_occurrences,
        to_json(h.passages.English_passages)::VARCHAR AS english_passages_json,
        to_json(h.passages.Translated_passages)::VARCHAR AS hindi_passages_json,
        to_json(m.passages.Translated_passages)::VARCHAR AS malayalam_passages_json
      FROM read_parquet(${sqlPath(hindiPath)}, file_row_number = true) h
      INNER JOIN read_parquet(${sqlPath(malayalamPath)}, file_row_number = true) m
        USING (file_row_number, query_id)
      WHERE h.passages.English_passages = m.passages.English_passages
      ORDER BY ${orderBy}
      ${limit}
    `);
    return reader.getRowObjectsJS().map((raw) => {
      const row = alignedRowSchema.parse(raw);
      if (
        row.english_passages_json.length !== row.hindi_passages_json.length ||
        row.english_passages_json.length !== row.malayalam_passages_json.length
      ) {
        throw new Error(`Passage alignment failed for query_id ${row.query_id}.`);
      }
      return {
        sourceRowId: row.source_row_id,
        queryId: row.query_id,
        queryIdOccurrences: row.query_id_occurrences,
        englishPassages: row.english_passages_json,
        hindiPassages: row.hindi_passages_json,
        malayalamPassages: row.malayalam_passages_json,
      };
    });
  } finally {
    connection.closeSync();
  }
}

export async function inspectCorpus(): Promise<{
  hindiRows: number;
  malayalamRows: number;
  alignedRows: number;
  mismatchedEnglishRows: number;
}> {
  const instance = await DuckDBInstance.create(":memory:");
  const connection = await instance.connect();
  try {
    const reader = await connection.runAndReadAll(`
      SELECT
        (SELECT count(*) FROM read_parquet(${sqlPath(hindiPath)}))::INTEGER AS hindi_rows,
        (SELECT count(*) FROM read_parquet(${sqlPath(malayalamPath)}))::INTEGER AS malayalam_rows,
        (SELECT count(*) FROM read_parquet(${sqlPath(hindiPath)}, file_row_number = true) h INNER JOIN read_parquet(${sqlPath(malayalamPath)}, file_row_number = true) m USING (file_row_number, query_id))::INTEGER AS aligned_rows,
        (SELECT count(*) FROM read_parquet(${sqlPath(hindiPath)}, file_row_number = true) h INNER JOIN read_parquet(${sqlPath(malayalamPath)}, file_row_number = true) m USING (file_row_number, query_id) WHERE h.passages.English_passages != m.passages.English_passages)::INTEGER AS mismatched_english_rows
    `);
    const row = z
      .object({
        hindi_rows: z.number(),
        malayalam_rows: z.number(),
        aligned_rows: z.number(),
        mismatched_english_rows: z.number(),
      })
      .parse(reader.getRowObjectsJS()[0]);
    return {
      hindiRows: row.hindi_rows,
      malayalamRows: row.malayalam_rows,
      alignedRows: row.aligned_rows,
      mismatchedEnglishRows: row.mismatched_english_rows,
    };
  } finally {
    connection.closeSync();
  }
}

export async function readBenchmarkCandidates(limit = 15): Promise<BenchmarkCandidate[]> {
  const instance = await DuckDBInstance.create(":memory:", { threads: "4" });
  const connection = await instance.connect();
  try {
    const reader = await connection.runAndReadAll(`
      WITH hindi AS (
        SELECT *, count(*) OVER (PARTITION BY query_id)::INTEGER AS query_id_occurrences
        FROM read_parquet(${sqlPath(hindiPath)}, file_row_number = true)
      )
      SELECT
        h.query_id::VARCHAR AS query_id,
        (h.file_row_number + 1)::VARCHAR AS source_row_id,
        h.query_id_occurrences,
        h.Eng_Query::VARCHAR AS english_query,
        h.query::VARCHAR AS hindi_query,
        m.query::VARCHAR AS malayalam_query,
        to_json(h.passages.is_selected)::VARCHAR AS selected_json
      FROM hindi h
      INNER JOIN read_parquet(${sqlPath(malayalamPath)}, file_row_number = true) m
        USING (file_row_number, query_id)
      WHERE
        list_contains(h.passages.is_selected, 1)
        AND length(h.Eng_Query) BETWEEN 10 AND 180
        AND length(h.query) BETWEEN 5 AND 250
        AND length(m.query) BETWEEN 5 AND 250
      ORDER BY hash(h.query_id), h.file_row_number
      LIMIT ${Math.max(1, Math.floor(limit))}
    `);
    const schema = z
      .object({
        query_id: z.union([z.string(), z.number(), z.bigint()]).transform(String),
        source_row_id: z.union([z.string(), z.number(), z.bigint()]).transform(String),
        query_id_occurrences: z.number().int().positive(),
        english_query: z.string().min(1),
        hindi_query: z.string().min(1),
        malayalam_query: z.string().min(1),
        selected_json: z.string().transform((value) => z.array(z.number().int()).parse(JSON.parse(value))),
      })
      .strict();
    return reader.getRowObjectsJS().map((raw) => {
      const row = schema.parse(raw);
      return {
        queryId: row.query_id,
        sourceRowId: row.source_row_id,
        queryIdOccurrences: row.query_id_occurrences,
        englishQuery: row.english_query,
        hindiQuery: row.hindi_query,
        malayalamQuery: row.malayalam_query,
        selectedPassageIndexes: row.selected_json
          .map((selected, index) => (selected === 1 ? index : -1))
          .filter((index) => index >= 0),
      };
    });
  } finally {
    connection.closeSync();
  }
}
