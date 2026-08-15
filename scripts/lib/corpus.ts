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
    english_passages_json: z.string().transform((value) => z.array(z.string()).parse(JSON.parse(value))),
    hindi_passages_json: z.string().transform((value) => z.array(z.string()).parse(JSON.parse(value))),
    malayalam_passages_json: z.string().transform((value) => z.array(z.string()).parse(JSON.parse(value))),
  })
  .strict();

export interface AlignedCorpusRow {
  sourceRowId: string;
  queryId: string;
  englishPassages: string[];
  hindiPassages: string[];
  malayalamPassages: string[];
}

export interface BenchmarkCandidate {
  queryId: string;
  sourceRowId: string;
  englishQuery: string;
  hindiQuery: string;
  malayalamQuery: string;
  selectedPassageIndexes: number[];
}

function sqlPath(path: string): string {
  return `'${path.replaceAll("'", "''")}'`;
}

export async function readAlignedRows(): Promise<AlignedCorpusRow[]> {
  const instance = await DuckDBInstance.create(":memory:", { threads: "4" });
  const connection = await instance.connect();
  try {
    const reader = await connection.runAndReadAll(`
      SELECT
        row_number() OVER (ORDER BY h.query_id)::VARCHAR AS source_row_id,
        h.query_id::VARCHAR AS query_id,
        to_json(h.passages.English_passages)::VARCHAR AS english_passages_json,
        to_json(h.passages.Translated_passages)::VARCHAR AS hindi_passages_json,
        to_json(m.passages.Translated_passages)::VARCHAR AS malayalam_passages_json
      FROM read_parquet(${sqlPath(hindiPath)}) h
      INNER JOIN read_parquet(${sqlPath(malayalamPath)}) m USING (query_id)
      WHERE h.passages.English_passages = m.passages.English_passages
      ORDER BY h.query_id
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
        (SELECT count(*) FROM read_parquet(${sqlPath(hindiPath)}) h INNER JOIN read_parquet(${sqlPath(malayalamPath)}) m USING (query_id))::INTEGER AS aligned_rows,
        (SELECT count(*) FROM read_parquet(${sqlPath(hindiPath)}) h INNER JOIN read_parquet(${sqlPath(malayalamPath)}) m USING (query_id) WHERE h.passages.English_passages != m.passages.English_passages)::INTEGER AS mismatched_english_rows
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
        SELECT *, row_number() OVER (ORDER BY query_id)::VARCHAR AS source_row_id
        FROM read_parquet(${sqlPath(hindiPath)})
      )
      SELECT
        h.query_id::VARCHAR AS query_id,
        h.source_row_id,
        h.Eng_Query::VARCHAR AS english_query,
        h.query::VARCHAR AS hindi_query,
        m.query::VARCHAR AS malayalam_query,
        to_json(h.passages.is_selected)::VARCHAR AS selected_json
      FROM hindi h
      INNER JOIN read_parquet(${sqlPath(malayalamPath)}) m USING (query_id)
      WHERE
        list_contains(h.passages.is_selected, 1)
        AND length(h.Eng_Query) BETWEEN 10 AND 180
        AND length(h.query) BETWEEN 5 AND 250
        AND length(m.query) BETWEEN 5 AND 250
      ORDER BY hash(h.query_id)
      LIMIT ${Math.max(1, Math.floor(limit))}
    `);
    const schema = z
      .object({
        query_id: z.union([z.string(), z.number(), z.bigint()]).transform(String),
        source_row_id: z.union([z.string(), z.number(), z.bigint()]).transform(String),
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
