import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

const forbiddenFiles = /(^|\/)(\.dev\.vars(?:\..*)?|\.env(?:\..*)?)$/u;
const allowedExample = /(^|\/)\.env\.example$/u;
const secretPatterns = [
  /gsk_[A-Za-z0-9_-]{20,}/gu,
  /(?:SARVAM|GROQ|QDRANT|CLOUDFLARE|BENCHMARK)_[A-Z_]*(?:KEY|TOKEN)[ \t]*=[ \t]*[^\s#]{8,}/gu,
  /authorization\s*[:=]\s*["']Bearer\s+[A-Za-z0-9._-]{20,}["']/giu,
  /api[-_ ]?subscription[-_ ]?key\s*[:=]\s*["'][A-Za-z0-9._-]{20,}["']/giu,
];

const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard"],
  { encoding: "utf8" },
)
  .split("\n")
  .filter(Boolean);
const findings: string[] = [];

for (const path of files) {
  if (forbiddenFiles.test(path) && !allowedExample.test(path)) {
    findings.push(`${path}: forbidden local configuration file`);
    continue;
  }
  if (statSync(path).size > 2_000_000) continue;
  const content = readFileSync(path);
  if (content.includes(0)) continue;
  const text = content.toString("utf8");
  for (const pattern of secretPatterns) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) findings.push(`${path}: matches ${pattern.source}`);
  }
}

if (findings.length > 0) {
  throw new Error(`Potential secrets detected:\n${findings.join("\n")}`);
}
console.log(`Secret scan passed for ${files.length} repository files.`);
