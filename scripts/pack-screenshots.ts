/**
 * Pack the captured screenshots and their revisions into one JSON file. The
 * capture workflow uploads this file without a ZIP archive, so the trusted
 * publisher reads it with `JSON.parse` instead of a ZIP parser.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { bundleName, FILES } from "./screenshot-files.ts";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

function positiveInteger(name: string): number {
  const value = Number(env(name));
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

const temp = env("RUNNER_TEMP");
const metadata = {
  repository: env("GITHUB_REPOSITORY"),
  pr: positiveInteger("PR_NUMBER"),
  head_sha: env("HEAD_SHA"),
  base_sha: env("BASE_SHA"),
  run_id: positiveInteger("GITHUB_RUN_ID"),
  run_attempt: positiveInteger("GITHUB_RUN_ATTEMPT"),
};
// A missing screenshot makes `readFileSync` throw, so the upload never starts.
const files = Object.fromEntries(
  FILES.map((name) => [
    name,
    readFileSync(path.join(temp, "visual-screenshots", name)).toString(
      "base64",
    ),
  ]),
);
const output = path.join(temp, bundleName(metadata.run_attempt));
writeFileSync(output, JSON.stringify({ metadata, files }));
console.log(`Packed ${FILES.length} screenshots into ${output}`);
