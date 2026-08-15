import { existsSync } from "node:fs";
import { hindiPath, inspectCorpus, malayalamPath } from "./lib/corpus";

if (!existsSync(hindiPath) || !existsSync(malayalamPath)) {
  throw new Error("Corpus files are missing. Run npm run corpus:download first.");
}
const result = await inspectCorpus();
console.log(JSON.stringify(result, null, 2));
if (result.hindiRows !== result.malayalamRows || result.alignedRows !== result.hindiRows) {
  throw new Error("Hindi and Malayalam query IDs are not fully aligned.");
}
if (result.mismatchedEnglishRows > 0) {
  throw new Error(`${result.mismatchedEnglishRows} aligned rows disagree on their English passages.`);
}

