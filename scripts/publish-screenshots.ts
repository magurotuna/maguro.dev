/**
 * Publish a validated screenshot bundle without checking out or executing PR
 * code. The trusted `main` workflow runs this file with Node.js type stripping
 * and installs no npm dependencies, so this file and `screenshot-files.ts` use
 * only Node.js built-ins.
 */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { crc32, inflateSync } from "node:zlib";
import { bundleName, FILES, PAGES, VIEWPORTS } from "./screenshot-files.ts";

export const SOURCE = "magurotuna/maguro.dev";
export const WORKFLOW = ".github/workflows/visual-test.yml";
/** Size limits in bytes. Tests lower them. */
export const LIMITS = { image: 5 * 1024 * 1024, bundle: 64 * 1024 * 1024 };
export const MARKER = "<!-- visual-screenshots-external:v1 -->";
const RUN_MARKER = /<!-- capture-run:(\d+):(\d+) -->/;
const SHA = /^[0-9a-f]{40}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const API_ROOT = "https://api.github.com";
const TIMEOUT_MS = 60_000;

/** An obsolete or ineligible run, not a publishing failure. */
export class Skip extends Error {}

/** A static, safe-to-log explanation of a rejected input. */
export class ValidationError extends Error {}

export class APIError extends Error {
  status: number;
  constructor(status: number) {
    // Never include response bodies, signed download URLs, or tokens in logs.
    super(`GitHub API returned HTTP ${status}`);
    this.status = status;
  }
}

export function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ValidationError(message);
}

// JavaScript treats two missing fields as equal (`undefined === undefined`), so
// check every ID before you compare it with another one.
function isId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function isSha(value: unknown): value is string {
  return typeof value === "string" && SHA.test(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === expected[index])
  );
}

export interface Capture {
  repository: string;
  pr: number;
  head_sha: string;
  base_sha: string;
  run_id: number;
  run_attempt: number;
}

const CAPTURE_KEYS = [
  "repository",
  "pr",
  "head_sha",
  "base_sha",
  "run_id",
  "run_attempt",
] as const;

export function sameCapture(value: unknown, capture: Capture): boolean {
  return (
    isPlainObject(value) &&
    hasExactKeys(value, CAPTURE_KEYS) &&
    CAPTURE_KEYS.every((key) => value[key] === capture[key])
  );
}

interface Repository {
  id: number;
}

interface Run {
  id: number;
  run_attempt: number;
  workflow_id: number;
  path: string;
  event: string;
  status: string;
  conclusion: string | null;
  repository: Repository;
  head_repository: Repository | null;
  head_sha: string;
  head_branch: string;
  pull_requests: { number: number }[];
}

interface PullRequest {
  state: string;
  head: { repo: Repository | null; ref: string; sha: string };
  base: { repo: Repository; ref: string; sha: string };
}

interface Artifact {
  id: number;
  name: string;
  expired: boolean;
  size_in_bytes: number;
  workflow_run: { id: number; head_sha: string } | null;
  digest?: string | null;
}

interface Comment {
  id: number;
  body: string;
  user: { login: string; type: string } | null;
}

interface TreeItem {
  path: string;
  mode: string;
  type: string;
  sha: string;
}

export interface WorkflowRunEvent {
  repository: { full_name: string; default_branch: string; id: number };
  workflow_run: { id: number; run_attempt: number };
}

/** The GitHub operations that the publisher uses. Tests replace them. */
export interface API {
  request<T>(path: string, method?: string, body?: unknown): Promise<T>;
  items<T>(path: string, key?: string): Promise<T[]>;
  download(artifactId: number): Promise<Buffer>;
}

async function boundedRead(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new ValidationError("Response exceeds the size limit");
    }
    chunks.push(value);
  }
}

export class GitHub implements API {
  token: string;
  fetch: typeof fetch;

  constructor(token: string | undefined, fetchImpl: typeof fetch = fetch) {
    ensure(
      token,
      "Missing publishing configuration; see docs/visual-screenshots.md",
    );
    this.token = token;
    this.fetch = fetchImpl;
  }

  open(apiPath: string, method = "GET", body?: unknown): Promise<Response> {
    ensure(apiPath.startsWith("/repos/"), "Unexpected API path");
    return this.fetch(API_ROOT + apiPath, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "maguro-dev-screenshot-publisher",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Return redirects to the caller. Do not follow them with the token.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }

  async request<T>(
    apiPath: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    const response = await this.open(apiPath, method, body);
    if (!response.ok) {
      await response.body?.cancel();
      throw new APIError(response.status);
    }
    const data = await boundedRead(response, 8 * 1024 * 1024);
    return JSON.parse(data.toString("utf8")) as T;
  }

  async items<T>(apiPath: string, key?: string): Promise<T[]> {
    const separator = apiPath.includes("?") ? "&" : "?";
    const result: T[] = [];
    for (let page = 1; page <= 20; page++) {
      const response = await this.request<Record<string, T[]> | T[]>(
        `${apiPath}${separator}per_page=100&page=${page}`,
      );
      const batch = key
        ? (response as Record<string, T[]>)[key]
        : (response as T[]);
      ensure(Array.isArray(batch), "Unexpected API listing");
      result.push(...batch);
      if (batch.length < 100) return result;
    }
    throw new ValidationError(
      "Too many API results; refusing an incomplete provenance check",
    );
  }

  async download(artifactId: number): Promise<Buffer> {
    // GitHub redirects to signed artifact storage. Do not forward Authorization.
    const response = await this.open(
      `/repos/${SOURCE}/actions/artifacts/${artifactId}/zip`,
    );
    if (response.ok) return boundedRead(response, LIMITS.bundle);
    await response.body?.cancel();
    if (response.status !== 302) throw new APIError(response.status);
    let url: URL;
    try {
      url = new URL(response.headers.get("location") ?? "");
    } catch {
      throw new ValidationError("Invalid artifact download redirect");
    }
    ensure(
      url.protocol === "https:" &&
        url.hostname !== "" &&
        url.username === "" &&
        url.password === "",
      "Invalid artifact download redirect",
    );
    const signed = await this.fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!signed.ok) {
      await signed.body?.cancel();
      throw new APIError(signed.status);
    }
    return boundedRead(signed, LIMITS.bundle);
  }
}

/** Use GitHub metadata, never an artifact, to choose the PR and run. */
export async function currentCapture(
  api: API,
  event: WorkflowRunEvent,
): Promise<Capture> {
  ensure(event.repository.full_name === SOURCE, "Wrong source repository");
  ensure(
    event.repository.default_branch === "main",
    "Expected main as default branch",
  );
  const sourceId = event.repository.id;
  const trigger = event.workflow_run;
  ensure(isId(sourceId), "Invalid source repository ID");
  ensure(isId(trigger.id) && isId(trigger.run_attempt), "Invalid run ID");
  const run = await api.request<Run>(
    `/repos/${SOURCE}/actions/runs/${trigger.id}`,
  );
  const workflow = await api.request<{ id: number; path: string }>(
    `/repos/${SOURCE}/actions/workflows/visual-test.yml`,
  );
  ensure(
    isId(workflow.id) &&
      run.id === trigger.id &&
      run.workflow_id === workflow.id &&
      run.path === WORKFLOW &&
      workflow.path === WORKFLOW,
    "Unexpected capture workflow",
  );
  ensure(run.repository?.id === sourceId, "Unexpected run repository");
  ensure(
    isSha(run.head_sha) &&
      typeof run.head_branch === "string" &&
      run.head_branch !== "",
    "Invalid revision",
  );
  if (
    run.event !== "pull_request" ||
    run.status !== "completed" ||
    run.conclusion !== "success" ||
    run.run_attempt !== trigger.run_attempt ||
    run.head_repository?.id !== sourceId
  ) {
    throw new Skip("Capture is incomplete, superseded, or from a fork");
  }
  if (run.pull_requests.length !== 1) {
    throw new Skip("Capture must have exactly one GitHub-associated PR");
  }
  const number = run.pull_requests[0]?.number;
  ensure(isId(number), "Invalid associated PR");
  const pr = await api.request<PullRequest>(`/repos/${SOURCE}/pulls/${number}`);
  if (
    pr.state !== "open" ||
    pr.base.ref !== "main" ||
    pr.base.repo?.id !== sourceId ||
    pr.head.repo?.id !== sourceId ||
    pr.head.sha !== run.head_sha ||
    pr.head.ref !== run.head_branch
  ) {
    throw new Skip(
      "PR is closed, from a fork, retargeted, or has a newer head",
    );
  }
  ensure(isSha(pr.base.sha), "Invalid revision");
  const query = new URLSearchParams({
    event: "pull_request",
    head_sha: run.head_sha,
  });
  const runs = await api.items<Run>(
    `/repos/${SOURCE}/actions/workflows/${workflow.id}/runs?${query}`,
    "workflow_runs",
  );
  for (const candidate of runs) {
    ensure(isId(candidate.id) && isId(candidate.run_attempt), "Invalid run ID");
  }
  const newer = runs.some(
    (candidate) =>
      candidate.head_branch === run.head_branch &&
      // A run from a deleted fork has `head_repository: null`.
      candidate.head_repository?.id === sourceId &&
      (candidate.id > run.id ||
        (candidate.id === run.id && candidate.run_attempt > run.run_attempt)),
  );
  // Even a newer pending or failed capture makes this run obsolete.
  if (newer) throw new Skip("A newer screenshot run or attempt exists");
  return {
    repository: SOURCE,
    pr: number,
    head_sha: run.head_sha,
    base_sha: pr.base.sha,
    run_id: run.id,
    run_attempt: run.run_attempt,
  };
}

export function validatePng(data: Buffer): void {
  ensure(
    data.length >= 8 && data.subarray(0, 8).equals(PNG_SIGNATURE),
    "Not a PNG",
  );
  let position = 8;
  const chunks: string[] = [];
  const compressed: Buffer[] = [];
  let width = 0;
  let height = 0;
  let color = 0;
  while (position < data.length) {
    ensure(position + 12 <= data.length, "Truncated PNG chunk");
    const size = data.readUInt32BE(position);
    const kindBytes = data.subarray(position + 4, position + 8);
    const kind = kindBytes.toString("latin1");
    const end = position + 12 + size;
    ensure(end <= data.length, "Invalid PNG chunk length");
    const payload = data.subarray(position + 8, end - 4);
    ensure(
      crc32(data.subarray(position + 4, end - 4)) ===
        data.readUInt32BE(end - 4),
      "PNG checksum mismatch",
    );
    if (chunks.length === 0) {
      ensure(kind === "IHDR" && size === 13, "Missing PNG header");
      width = payload.readUInt32BE(0);
      height = payload.readUInt32BE(4);
      color = payload.readUInt8(9);
      ensure(
        width > 0 &&
          width <= 4096 &&
          height > 0 &&
          height <= 32768 &&
          width * height <= 20_000_000,
        "PNG dimensions exceed screenshot limits",
      );
      ensure(
        payload.readUInt8(8) === 8 &&
          (color === 2 || color === 6) &&
          payload.readUInt8(10) === 0 &&
          payload.readUInt8(11) === 0 &&
          payload.readUInt8(12) === 0,
        "Expected a noninterlaced RGB/RGBA browser screenshot",
      );
    } else if (kind === "IHDR") {
      throw new ValidationError("Duplicate PNG header");
    } else if (kind === "IDAT") {
      compressed.push(payload);
    } else if (kind === "IEND") {
      ensure(size === 0 && end === data.length, "Trailing data after PNG");
    } else {
      ensure(
        kind === "PLTE" || (kindBytes.readUInt8(0) & 32) !== 0,
        "Unknown critical PNG chunk",
      );
    }
    chunks.push(kind);
    position = end;
  }
  const idat = Buffer.concat(compressed);
  ensure(chunks.at(-1) === "IEND" && idat.length > 0, "Incomplete PNG");
  const rowSize = width * (color === 2 ? 3 : 4) + 1;
  const expected = rowSize * height;
  let pixels: Buffer;
  try {
    // `maxOutputLength` stops a decompression bomb. `info` reports how much
    // input zlib used, which finds data after the end of the zlib stream.
    const result = inflateSync(idat, {
      maxOutputLength: expected,
      info: true,
    }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    pixels = result.buffer;
    ensure(result.engine.bytesWritten === idat.length, "Trailing pixel data");
  } catch {
    throw new ValidationError("Invalid or oversized PNG pixel data");
  }
  ensure(pixels.length === expected, "Invalid or oversized PNG pixel data");
  for (let offset = 0; offset < expected; offset += rowSize) {
    ensure(pixels.readUInt8(offset) <= 4, "Invalid PNG row filter");
  }
}

/** Parse and check the JSON bundle that `pack-screenshots.ts` wrote. */
export function validateBundle(
  data: Buffer,
  capture: Capture,
): Map<string, Buffer> {
  ensure(data.length <= LIMITS.bundle, "Artifact is too large");
  let bundle: unknown;
  try {
    bundle = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
  } catch {
    throw new ValidationError("Artifact is not valid JSON");
  }
  ensure(
    isPlainObject(bundle) && hasExactKeys(bundle, ["metadata", "files"]),
    "Unexpected artifact structure",
  );
  ensure(
    sameCapture(bundle.metadata, capture),
    "Artifact revisions/provenance do not match",
  );
  const files = bundle.files;
  ensure(
    isPlainObject(files) && hasExactKeys(files, FILES),
    "Expected exactly the 24 screenshots",
  );
  const images = new Map<string, Buffer>();
  for (const name of FILES) {
    const encoded = files[name];
    // Buffer.from() skips characters that are not base64, so check first.
    ensure(
      typeof encoded === "string" &&
        encoded.length % 4 === 0 &&
        BASE64.test(encoded),
      "Invalid screenshot encoding",
    );
    const image = Buffer.from(encoded, "base64");
    ensure(image.toString("base64") === encoded, "Invalid screenshot encoding");
    ensure(
      image.length > 0 && image.length <= LIMITS.image,
      "Screenshot exceeds size limit",
    );
    validatePng(image);
    images.set(name, image);
  }
  return images;
}

export async function downloadImages(
  api: API,
  capture: Capture,
): Promise<Map<string, Buffer>> {
  const artifacts = await api.items<Artifact>(
    `/repos/${SOURCE}/actions/runs/${capture.run_id}/artifacts`,
    "artifacts",
  );
  const matching = artifacts.filter(
    (artifact) => artifact.name === bundleName(capture.run_attempt),
  );
  ensure(
    matching.length === 1,
    "Expected exactly one artifact for this capture attempt",
  );
  const artifact = matching[0]!;
  ensure(
    isId(artifact.id) &&
      artifact.expired === false &&
      isId(artifact.size_in_bytes) &&
      artifact.size_in_bytes <= LIMITS.bundle,
    "Artifact expired or exceeds size limit",
  );
  ensure(
    artifact.workflow_run?.id === capture.run_id &&
      artifact.workflow_run.head_sha === capture.head_sha,
    "Artifact belongs to another run or revision",
  );
  const data = await api.download(artifact.id);
  const digest = createHash("sha256").update(data).digest("hex");
  ensure(
    artifact.digest === `sha256:${digest}`,
    "Artifact SHA256 does not match GitHub metadata",
  );
  return validateBundle(data, capture);
}

export function blobSha(content: Buffer): string {
  return createHash("sha1")
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest("hex");
}

function sameEntries(
  actual: Map<string, string>,
  expected: Map<string, string>,
): boolean {
  return (
    actual.size === expected.size &&
    [...expected].every(([name, sha]) => actual.get(name) === sha)
  );
}

export async function publishImages(
  api: API,
  destination: string,
  capture: Capture,
  images: Map<string, Buffer>,
): Promise<string> {
  ensure(
    /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(destination) &&
      destination.toLowerCase() !== SOURCE.toLowerCase(),
    "Invalid external image repository",
  );
  const root = `/repos/${destination}`;
  const repository = await api.request<{
    visibility: string;
    archived: boolean;
  }>(root);
  ensure(
    repository.visibility === "public" && repository.archived === false,
    "Image repository must be public and writable",
  );
  // GitHub's Git Data API needs an initialized repository, even for orphan commits.
  await api.request(`${root}/git/ref/heads/main`);
  const branch = `screenshots/pr-${capture.pr}/run-${capture.run_id}-${capture.run_attempt}`;
  const names = [...images.keys()].sort();
  const expected = new Map(
    names.map((name) => [name, blobSha(images.get(name)!)]),
  );

  async function existingCommit(): Promise<string | null> {
    let ref: { object: { sha: string } };
    try {
      ref = await api.request(`${root}/git/ref/heads/${branch}`);
    } catch (error) {
      if (error instanceof APIError && error.status === 404) return null;
      throw error;
    }
    const sha = ref.object.sha;
    ensure(isSha(sha), "Invalid existing image commit");
    const commit = await api.request<{ tree: { sha: string } }>(
      `${root}/git/commits/${sha}`,
    );
    ensure(isSha(commit.tree.sha), "Invalid existing image tree");
    const tree = await api.request<{ tree: TreeItem[]; truncated?: boolean }>(
      `${root}/git/trees/${commit.tree.sha}?recursive=1`,
    );
    ensure(!tree.truncated, "Cannot verify existing image tree");
    const files = new Map<string, string>();
    for (const item of tree.tree) {
      if (item.type === "tree") {
        ensure(
          item.path === "main" || item.path === "pr",
          "Unexpected existing image directory",
        );
      } else {
        ensure(
          item.type === "blob" && item.mode === "100644",
          "Unexpected existing image entry",
        );
        files.set(item.path, item.sha);
      }
    }
    ensure(
      sameEntries(files, expected),
      "Existing immutable capture has different images",
    );
    return sha;
  }

  const existing = await existingCommit();
  if (existing) return existing;
  const tree = [];
  for (const name of names) {
    const blob = await api.request<{ sha: string }>(
      `${root}/git/blobs`,
      "POST",
      { encoding: "base64", content: images.get(name)!.toString("base64") },
    );
    ensure(
      blob.sha === expected.get(name),
      "Uploaded image blob hash mismatch",
    );
    tree.push({ path: name, mode: "100644", type: "blob", sha: blob.sha });
  }
  const createdTree = await api.request<{ sha: string }>(
    `${root}/git/trees`,
    "POST",
    { tree },
  );
  const commit = await api.request<{ sha: string }>(
    `${root}/git/commits`,
    "POST",
    {
      message: `PR #${capture.pr} screenshots (run ${capture.run_id}, attempt ${capture.run_attempt})`,
      tree: createdTree.sha,
      parents: [],
    },
  );
  try {
    await api.request(`${root}/git/refs`, "POST", {
      ref: `refs/heads/${branch}`,
      sha: commit.sha,
    });
    return commit.sha;
  } catch (error) {
    if (!(error instanceof APIError) || error.status !== 422) throw error;
    // Retry after an ambiguous prior result without overwriting any ref.
    const sha = await existingCommit();
    ensure(sha !== null, "Failed to create image ref");
    return sha;
  }
}

async function findComment(
  api: API,
  capture: Capture,
): Promise<Comment | null> {
  const comments = await api.items<Comment>(
    `/repos/${SOURCE}/issues/${capture.pr}/comments`,
  );
  const matches = comments.filter(
    (comment) =>
      comment.user?.login === "github-actions[bot]" &&
      comment.user.type === "Bot" &&
      typeof comment.body === "string" &&
      comment.body.startsWith(`${MARKER}\n`),
  );
  for (const comment of matches) {
    ensure(isId(comment.id), "Invalid comment ID");
    const match = RUN_MARKER.exec(comment.body);
    ensure(match, "Existing publisher comment lacks run metadata");
    // BigInt keeps precision for any number of digits.
    const runId = BigInt(match[1]!);
    const attempt = BigInt(match[2]!);
    const currentRun = BigInt(capture.run_id);
    if (
      runId > currentRun ||
      (runId === currentRun && attempt > BigInt(capture.run_attempt))
    ) {
      throw new Skip("A newer capture is already in the PR comment");
    }
  }
  let latest: Comment | null = null;
  for (const comment of matches) {
    if (latest === null || comment.id > latest.id) latest = comment;
  }
  return latest;
}

export function commentBody(
  destination: string,
  sha: string,
  capture: Capture,
): string {
  ensure(isSha(sha), "Invalid image commit SHA");
  const base = `https://raw.githubusercontent.com/${destination}/${sha}`;
  const lines = [
    MARKER,
    `<!-- capture-run:${capture.run_id}:${capture.run_attempt} -->`,
    "## Visual Screenshots",
    "",
    `Comparing **main** (\`${capture.base_sha.slice(0, 7)}\`, left) vs **PR head** ` +
      `(\`${capture.head_sha.slice(0, 7)}\`, right).`,
    "",
    `[Capture run](https://github.com/${SOURCE}/actions/runs/${capture.run_id}/attempts/${capture.run_attempt})` +
      ` · [Immutable images](https://github.com/${destination}/tree/${sha})`,
    "",
  ];
  for (const page of PAGES) {
    lines.push("<details>", `<summary><strong>${page}</strong></summary>`, "");
    for (const viewport of VIEWPORTS) {
      const filename = `${page}-${viewport}.png`;
      lines.push(
        `#### ${viewport}`,
        "",
        "| main | PR |",
        "|:----:|:--:|",
        `| ![main](${base}/main/${filename}) | ![PR](${base}/pr/${filename}) |`,
        "",
      );
    }
    lines.push("</details>", "");
  }
  return lines.join("\n");
}

export async function publish(
  api: API,
  imagesApi: API,
  event: WorkflowRunEvent,
  destination: string,
  log: (message: string) => void = console.log,
): Promise<void> {
  const capture = await currentCapture(api, event);
  await findComment(api, capture);
  const images = await downloadImages(api, capture);
  if (!sameCapture(await currentCapture(api, event), capture)) {
    throw new Skip("PR revisions changed while downloading");
  }
  const sha = await publishImages(imagesApi, destination, capture, images);
  if (!sameCapture(await currentCapture(api, event), capture)) {
    throw new Skip(
      "PR revisions changed while publishing; images retained without a comment update",
    );
  }
  const comment = await findComment(api, capture);
  const body = commentBody(destination, sha, capture);
  if (comment === null) {
    await api.request(
      `/repos/${SOURCE}/issues/${capture.pr}/comments`,
      "POST",
      {
        body,
      },
    );
  } else if (comment.body !== body) {
    await api.request(
      `/repos/${SOURCE}/issues/comments/${comment.id}`,
      "PATCH",
      { body },
    );
  }
  log(`Published 24 images: https://github.com/${destination}/tree/${sha}`);
}

async function main(): Promise<number> {
  try {
    ensure(
      process.env.GITHUB_EVENT_NAME === "workflow_run" &&
        process.env.GITHUB_REF === "refs/heads/main",
      "Publisher must run on the trusted main workflow_run ref",
    );
    const event = JSON.parse(
      readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8"),
    ) as WorkflowRunEvent;
    await publish(
      new GitHub(process.env.GITHUB_TOKEN),
      new GitHub(process.env.SCREENSHOTS_TOKEN),
      event,
      process.env.SCREENSHOTS_REPOSITORY ?? "",
    );
    return 0;
  } catch (error) {
    if (error instanceof Skip) {
      console.log(`Skipped: ${error.message}`);
      return 0;
    }
    if (error instanceof ValidationError || error instanceof APIError) {
      console.error(`Screenshot publication failed: ${error.message}`);
      return 1;
    }
    // Keep transport errors, signed URLs, and credentials out of Actions logs.
    const name = error instanceof Error ? error.constructor.name : typeof error;
    console.error(
      `Screenshot publication failed (${name}); check setup and artifact validation.`,
    );
    return 1;
  }
}

if (
  process.argv[1] &&
  // Node.js resolves symlinks in the path of the main module, so compare real
  // paths. Otherwise a symlinked path would skip main() and exit with code 0.
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = await main();
}
