import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, describe, test, vi } from "vite-plus/test";
import {
  APIError,
  blobSha,
  GitHub,
  LIMITS,
  MARKER,
  publish,
  publishImages,
  Skip,
  SOURCE,
  validateBundle,
  validatePng,
  ValidationError,
  WORKFLOW,
} from "./publish-screenshots.ts";
import { FILES } from "./screenshot-files.ts";

const DESTINATION = "magurotuna/maguro-dev-screenshots";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const COMMIT = "c".repeat(40);
const CAPTURE = {
  repository: SOURCE,
  pr: 161,
  head_sha: HEAD,
  base_sha: BASE,
  run_id: 123,
  run_attempt: 1,
};
const EVENT = {
  repository: { full_name: SOURCE, default_branch: "main", id: 42 },
  workflow_run: { id: 123, run_attempt: 1 },
};
const ORIGINAL_LIMITS = { ...LIMITS };

afterEach(() => {
  Object.assign(LIMITS, ORIGINAL_LIMITS);
});

function chunk(kind, content) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(content.length);
  const body = Buffer.concat([Buffer.from(kind, "latin1"), content]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

function png(pixels = Buffer.from([0, 255, 0, 0, 255]), idat) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", idat ?? deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function encodedFiles(image = png()) {
  return Object.fromEntries(
    FILES.map((name) => [name, image.toString("base64")]),
  );
}

function bundle({ metadata = CAPTURE, files = encodedFiles() } = {}) {
  return Buffer.from(JSON.stringify({ metadata, files }));
}

const clone = (value) => structuredClone(value);

class SourceAPI {
  constructor() {
    this.writes = [];
    this.comments = [];
    this.run = {
      id: 123,
      run_attempt: 1,
      workflow_id: 7,
      path: WORKFLOW,
      event: "pull_request",
      status: "completed",
      conclusion: "success",
      repository: { id: 42 },
      head_repository: { id: 42 },
      head_sha: HEAD,
      head_branch: "feature",
      pull_requests: [{ number: 161 }],
    };
    this.pr = {
      state: "open",
      head: { repo: { id: 42 }, ref: "feature", sha: HEAD },
      base: { repo: { id: 42 }, ref: "main", sha: BASE },
    };
    this.workflow = { id: 7, path: WORKFLOW };
    this.runs = [this.run];
    this.data = bundle();
    this.artifacts = [
      {
        id: 1,
        name: "visual-screenshots-1.json",
        expired: false,
        size_in_bytes: this.data.length,
        workflow_run: { id: 123, head_sha: HEAD },
        digest: `sha256:${createHash("sha256").update(this.data).digest("hex")}`,
      },
    ];
  }

  async request(apiPath, method = "GET", body) {
    if (method !== "GET") {
      this.writes.push([apiPath, method, body]);
      if (method === "POST") {
        this.comments.push({
          id: 2,
          body: body.body,
          user: { type: "Bot", login: "github-actions[bot]" },
        });
      }
      return {};
    }
    if (apiPath.endsWith("/actions/runs/123")) return clone(this.run);
    if (apiPath.endsWith("/actions/workflows/visual-test.yml")) {
      return clone(this.workflow);
    }
    if (apiPath.endsWith("/pulls/161")) return clone(this.pr);
    throw new Error(`Unexpected request ${apiPath}`);
  }

  async items(apiPath, key) {
    if (key === "workflow_runs") return clone(this.runs);
    if (key === "artifacts") return clone(this.artifacts);
    if (apiPath.endsWith("/comments")) return clone(this.comments);
    throw new Error(`Unexpected listing ${apiPath}`);
  }

  async download(artifactId) {
    assert.equal(artifactId, 1);
    return this.data;
  }
}

class ImagesAPI {
  constructor() {
    this.writes = [];
    this.ref = null;
    this.tree = [];
    this.visibility = "public";
    this.afterWrite = () => {};
  }

  async request(apiPath, method = "GET", body) {
    const root = `/repos/${DESTINATION}`;
    assert.ok(apiPath.startsWith(root), apiPath);
    if (method === "GET") {
      if (apiPath === root) {
        return { visibility: this.visibility, archived: false };
      }
      if (apiPath.endsWith("/git/ref/heads/main")) {
        return { object: { sha: BASE } };
      }
      if (apiPath.includes("/git/ref/heads/screenshots/")) {
        if (this.ref === null) throw new APIError(404);
        return { object: { sha: this.ref } };
      }
      if (apiPath.endsWith(`/git/commits/${COMMIT}`)) {
        return { tree: { sha: "d".repeat(40) } };
      }
      if (apiPath.includes("/git/trees/")) {
        return { tree: clone(this.tree), truncated: false };
      }
    } else {
      this.writes.push([apiPath, method, body]);
      this.afterWrite();
      if (apiPath.endsWith("/git/blobs")) {
        return { sha: blobSha(Buffer.from(body.content, "base64")) };
      }
      if (apiPath.endsWith("/git/trees")) {
        this.tree = body.tree;
        return { sha: "d".repeat(40) };
      }
      if (apiPath.endsWith("/git/commits")) return { sha: COMMIT };
      if (apiPath.endsWith("/git/refs")) {
        this.ref = body.sha;
        return { object: { sha: this.ref } };
      }
    }
    throw new Error(`Unexpected request ${method} ${apiPath}`);
  }
}

describe("publish", () => {
  let source;
  let images;

  function setUp() {
    source = new SourceAPI();
    images = new ImagesAPI();
  }

  const run = () => publish(source, images, EVENT, DESTINATION, () => {});

  async function assertNoPublication(errorClass) {
    await assert.rejects(run(), errorClass);
    assert.deepEqual(source.writes, []);
    assert.deepEqual(images.writes, []);
  }

  test("a valid capture publishes only images and a commit-pinned inline comment", async () => {
    setUp();
    source.comments = [
      {
        id: 1,
        body: "<!-- visual-screenshots-comment -->\nLegacy URL",
        user: { login: "github-actions[bot]", type: "Bot" },
      },
    ];
    await run();
    assert.equal(images.tree.length, 24);
    assert.deepEqual(images.tree.map((entry) => entry.path).sort(), FILES);
    assert.equal(images.writes.length, 27);
    assert.ok(images.writes.every(([, method]) => method === "POST"));
    assert.equal(
      source.comments[0].body,
      "<!-- visual-screenshots-comment -->\nLegacy URL",
    );
    assert.equal(source.writes.length, 1);
    const body = source.writes[0][2].body;
    const imageBase = `https://raw.githubusercontent.com/${DESTINATION}/${COMMIT}/`;
    assert.equal(body.split(imageBase).length - 1, 24);
    assert.equal(body.split("| ![main]").length - 1, 12);
    assert.ok(body.includes("`aaaaaaa`"));
    assert.ok(body.includes("/attempts/1"));
    assert.equal(
      images.writes.at(-1)[2].ref,
      "refs/heads/screenshots/pr-161/run-123-1",
    );
    assert.deepEqual(images.writes.at(-2)[2].parents, []);
  });

  test("a publisher retry reuses the immutable images and comment", async () => {
    setUp();
    await run();
    images.writes = [];
    source.writes = [];
    await run();
    assert.deepEqual(images.writes, []);
    assert.deepEqual(source.writes, []);
  });

  test("an existing capture cannot be overwritten", async () => {
    setUp();
    await run();
    images.tree[0].sha = "e".repeat(40);
    images.writes = [];
    source.writes = [];
    await assertNoPublication(ValidationError);
  });

  test("fork captures and fork PRs are skipped", async () => {
    for (const change of [
      () => (source.run.head_repository.id = 99),
      () => (source.run.head_repository = null),
      () => (source.pr.head.repo.id = 99),
      () => (source.pr.head.repo = null),
    ]) {
      setUp();
      change();
      await assertNoPublication(Skip);
    }
  });

  test("a wrong workflow is rejected", async () => {
    for (const [key, value] of [
      ["path", ".github/workflows/evil.yml"],
      ["workflow_id", 99],
    ]) {
      setUp();
      source.run[key] = value;
      await assertNoPublication(ValidationError);
    }
  });

  test("missing IDs never compare as equal", async () => {
    for (const change of [
      (event) => delete event.repository.id,
      (event) => delete event.workflow_run.run_attempt,
    ]) {
      setUp();
      const event = clone(EVENT);
      change(event);
      await assert.rejects(
        publish(source, images, event, DESTINATION, () => {}),
        ValidationError,
      );
    }
    setUp();
    delete source.run.repository.id;
    await assertNoPublication(ValidationError);

    // Each pair below would compare `undefined === undefined` without the ID
    // checks.
    setUp();
    delete source.workflow.id;
    delete source.run.workflow_id;
    await assertNoPublication(ValidationError);

    setUp();
    const event = clone(EVENT);
    delete event.repository.id;
    delete source.run.repository.id;
    delete source.run.head_repository.id;
    delete source.pr.base.repo.id;
    delete source.pr.head.repo.id;
    for (const candidate of source.runs) delete candidate.head_repository.id;
    await assert.rejects(
      publish(source, images, event, DESTINATION, () => {}),
      ValidationError,
    );
    assert.deepEqual(source.writes, []);
    assert.deepEqual(images.writes, []);
  });

  test("unassociated, closed, retargeted, and stale PRs are skipped", async () => {
    for (const change of [
      () => (source.run.pull_requests = []),
      () => (source.pr.state = "closed"),
      () => (source.pr.base.ref = "other"),
      () => (source.pr.head.sha = "f".repeat(40)),
      () => (source.run.run_attempt = 2),
      () => (source.run.conclusion = "failure"),
    ]) {
      setUp();
      change();
      await assertNoPublication(Skip);
    }
  });

  test("a listed run or a publisher comment without an ID fails closed", async () => {
    // Without the ID checks, these entries would not count as newer, and the
    // publisher would continue.
    for (const change of [
      () => {
        const candidate = clone(source.run);
        delete candidate.id;
        source.runs.push(candidate);
      },
      () => {
        const candidate = clone(source.run);
        delete candidate.run_attempt;
        source.runs.push(candidate);
      },
      () => {
        source.comments = [
          {
            user: { type: "Bot", login: "github-actions[bot]" },
            body: `${MARKER}\n<!-- capture-run:122:1 -->`,
          },
        ];
      },
    ]) {
      setUp();
      change();
      await assertNoPublication(ValidationError);
    }
  });

  test("a newer pending run suppresses an older success", async () => {
    setUp();
    source.runs.push({
      ...clone(source.run),
      id: 124,
      status: "in_progress",
      conclusion: null,
    });
    await assertNoPublication(Skip);
  });

  test("a newer run from a deleted fork is ignored", async () => {
    setUp();
    source.runs.push({ ...clone(source.run), id: 124, head_repository: null });
    await run();
    assert.equal(source.writes.length, 1);
  });

  test("a newer comment cannot be replaced", async () => {
    setUp();
    source.comments = [
      {
        id: 2,
        user: { type: "Bot", login: "github-actions[bot]" },
        body: `${MARKER}\n<!-- capture-run:124:1 -->`,
      },
    ];
    await assertNoPublication(Skip);
  });

  test("a newer capture updates the latest publisher comment", async () => {
    setUp();
    const user = { type: "Bot", login: "github-actions[bot]" };
    source.comments = [
      { id: 5, user, body: `${MARKER}\n<!-- capture-run:122:2 -->\nOld` },
      { id: 3, user, body: `${MARKER}\n<!-- capture-run:121:1 -->\nOld` },
    ];
    await run();
    assert.equal(source.writes.length, 1);
    const [apiPath, method, body] = source.writes[0];
    assert.equal(method, "PATCH");
    assert.equal(apiPath, `/repos/${SOURCE}/issues/comments/5`);
    assert.ok(body.body.includes("<!-- capture-run:123:1 -->"));
  });

  test("an existing ref with the same images completes a failed ref creation", async () => {
    for (const created of [true, false]) {
      setUp();
      const request = images.request.bind(images);
      images.request = async (apiPath, method, body) => {
        if (method === "POST" && apiPath.endsWith("/git/refs")) {
          images.writes.push([apiPath, method, body]);
          // An earlier attempt created the ref, but its response was lost.
          if (created) images.ref = body.sha;
          throw new APIError(422);
        }
        return request(apiPath, method, body);
      };
      if (created) {
        await run();
        assert.equal(source.writes.length, 1);
        assert.equal(source.writes[0][1], "POST");
        assert.ok(source.writes[0][2].body.includes(COMMIT));
      } else {
        await assert.rejects(run(), /Failed to create image ref/);
        assert.deepEqual(source.writes, []);
      }
    }
  });

  test("a marker comment from a user is ignored", async () => {
    setUp();
    source.comments = [
      {
        id: 1,
        user: { type: "User", login: "someone" },
        body: `${MARKER}\n<!-- capture-run:999:1 -->`,
      },
    ];
    await run();
    assert.equal(source.writes[0][1], "POST");
  });

  test("a head change during publication prevents the comment", async () => {
    setUp();
    images.afterWrite = () => (source.pr.head.sha = "f".repeat(40));
    await assert.rejects(run(), Skip);
    assert.ok(images.writes.length > 0);
    assert.deepEqual(source.writes, []);
  });

  test("a base change rejects the stale artifact", async () => {
    setUp();
    source.pr.base.sha = "f".repeat(40);
    await assertNoPublication(ValidationError);
  });

  test("wrong-attempt, expired, oversized, wrong-run, and wrong-digest artifacts are rejected", async () => {
    for (const mutation of [
      { name: "visual-screenshots-2.json" },
      { name: "visual-screenshots-1" },
      { expired: true },
      { size_in_bytes: LIMITS.bundle + 1 },
      { workflow_run: { id: 124, head_sha: HEAD } },
      { workflow_run: null },
      { digest: `sha256:${"0".repeat(64)}` },
      { digest: null },
    ]) {
      setUp();
      Object.assign(source.artifacts[0], mutation);
      await assertNoPublication(ValidationError);
    }
  });

  test("duplicate matching artifacts are rejected", async () => {
    setUp();
    source.artifacts.push(clone(source.artifacts[0]));
    await assertNoPublication(ValidationError);
  });

  test("the app repository and a private destination are rejected", async () => {
    setUp();
    await assert.rejects(
      publishImages(images, SOURCE, CAPTURE, new Map()),
      ValidationError,
    );
    images.visibility = "private";
    await assertNoPublication(ValidationError);
  });
});

describe("validateBundle", () => {
  test("a complete bundle returns the 24 screenshots", () => {
    assert.deepEqual([...validateBundle(bundle(), CAPTURE).keys()], FILES);
  });

  test("missing, extra, and unsafe file names are rejected", () => {
    for (const name of [
      "../scripts/publish-screenshots.ts",
      "/tmp/image.png",
      "main/../../x.png",
      "main\\home-desktop.png",
      ".github/workflows/injected.yml",
      "main/x.svg",
    ]) {
      const files = encodedFiles();
      delete files["main/home-desktop.png"];
      files[name] = png().toString("base64");
      assert.throws(
        () => validateBundle(bundle({ files }), CAPTURE),
        ValidationError,
        name,
      );
    }
    const files = encodedFiles();
    delete files["main/home-desktop.png"];
    assert.throws(
      () => validateBundle(bundle({ files }), CAPTURE),
      ValidationError,
    );
    const extra = encodedFiles();
    extra["main/extra.png"] = png().toString("base64");
    assert.throws(
      () => validateBundle(bundle({ files: extra }), CAPTURE),
      ValidationError,
    );
  });

  test("a __proto__ key in the JSON text is rejected", () => {
    const text = JSON.stringify({ metadata: CAPTURE, files: encodedFiles() });
    const withProto = text.replace(
      '"files":{',
      `"files":{"__proto__":"${png().toString("base64")}",`,
    );
    assert.throws(
      () => validateBundle(Buffer.from(withProto), CAPTURE),
      ValidationError,
    );
    const topLevel = text.replace("{", '{"__proto__":{},');
    assert.throws(
      () => validateBundle(Buffer.from(topLevel), CAPTURE),
      ValidationError,
    );
  });

  test("an unexpected structure or encoding is rejected", () => {
    const valid = JSON.parse(bundle().toString());
    for (const data of [
      "not json",
      "[]",
      "null",
      JSON.stringify({ metadata: CAPTURE }),
      JSON.stringify({ ...valid, extra: 1 }),
      JSON.stringify({ ...valid, files: [] }),
    ]) {
      assert.throws(
        () => validateBundle(Buffer.from(data), CAPTURE),
        ValidationError,
        data.slice(0, 40),
      );
    }
    // Put invalid UTF-8 inside a string value. A lenient decoder would change
    // it to U+FFFD and parse the JSON, so only fatal decoding gives this error.
    const data = bundle();
    const index = data.indexOf(SOURCE) + SOURCE.length;
    const invalidUtf8 = Buffer.concat([
      data.subarray(0, index),
      Buffer.from([0xff]),
      data.subarray(index),
    ]);
    assert.throws(() => validateBundle(invalidUtf8, CAPTURE), /not valid JSON/);
  });

  test("forged metadata cannot choose the PR, run, or revision", () => {
    for (const metadata of [
      { ...CAPTURE, pr: 162 },
      { ...CAPTURE, pr: "161" },
      { ...CAPTURE, run_id: 124 },
      { ...CAPTURE, head_sha: "0".repeat(40) },
      { ...CAPTURE, extra: true },
      { ...CAPTURE, run_attempt: undefined },
    ]) {
      assert.throws(
        () => validateBundle(bundle({ metadata }), CAPTURE),
        ValidationError,
        JSON.stringify(metadata),
      );
    }
  });

  test("base64 that Buffer.from() would accept loosely is rejected", () => {
    const image = png().toString("base64");
    for (const encoded of [
      `${image.slice(0, 8)}$${image.slice(9)}`,
      `${image.slice(0, 8)} ${image.slice(8)}`,
      `${image.slice(0, 8)}\n${image.slice(8)}`,
      image.replace(/=+$/, ""),
      image.replaceAll("+", "-").replaceAll("/", "_"),
      "",
      123,
    ]) {
      const files = encodedFiles();
      files["pr/home-desktop.png"] = encoded;
      assert.throws(
        () => validateBundle(bundle({ files }), CAPTURE),
        ValidationError,
        String(encoded).slice(0, 20),
      );
    }
  });

  test("image and bundle size limits are enforced", () => {
    LIMITS.image = 10;
    assert.throws(() => validateBundle(bundle(), CAPTURE), /size limit/);
    LIMITS.image = ORIGINAL_LIMITS.image;
    LIMITS.bundle = 10;
    assert.throws(() => validateBundle(bundle(), CAPTURE), /too large/);
  });

  test("the bundle that pack-screenshots.ts writes passes validation", () => {
    const temp = mkdtempSync(path.join(tmpdir(), "screenshots-"));
    try {
      for (const name of FILES) {
        mkdirSync(path.join(temp, "visual-screenshots", path.dirname(name)), {
          recursive: true,
        });
        writeFileSync(path.join(temp, "visual-screenshots", name), png());
      }
      const result = spawnSync(
        process.execPath,
        ["scripts/pack-screenshots.ts"],
        {
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            RUNNER_TEMP: temp,
            GITHUB_REPOSITORY: SOURCE,
            PR_NUMBER: "161",
            HEAD_SHA: HEAD,
            BASE_SHA: BASE,
            GITHUB_RUN_ID: "123",
            GITHUB_RUN_ATTEMPT: "1",
          },
        },
      );
      assert.equal(result.status, 0, result.stderr);
      const data = readFileSync(path.join(temp, "visual-screenshots-1.json"));
      assert.equal(validateBundle(data, CAPTURE).size, 24);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

describe("validatePng", () => {
  test("a valid screenshot passes", () => {
    validatePng(png());
  });

  test("corrupt images and decompression bombs are rejected", () => {
    // Change only the last CRC byte of IEND. The chunk is otherwise valid.
    const badChecksum = Buffer.from(png());
    badChecksum[badChecksum.length - 1] ^= 1;
    const trailingZlibData = Buffer.concat([
      deflateSync(Buffer.from([0, 255, 0, 0, 255])),
      Buffer.from("junk"),
    ]);
    for (const image of [
      Buffer.from("not png"),
      Buffer.concat([png(), Buffer.from("<script>")]),
      badChecksum,
      png(Buffer.alloc(100_000)),
      png(Buffer.from([5, 0, 0, 0, 0])),
      png(undefined, trailingZlibData),
      png(undefined, Buffer.alloc(0)),
      png(undefined, deflateSync(Buffer.from([0, 255]))),
    ]) {
      assert.throws(() => validatePng(image), ValidationError);
    }
  });
});

describe("GitHub transport", () => {
  test("the signed download never receives the API token", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "https://artifacts.example.invalid/signed" },
        }),
      )
      .mockResolvedValueOnce(new Response("bundle"));
    const api = new GitHub("test-placeholder", fetchMock);
    assert.equal((await api.download(1)).toString(), "bundle");
    assert.equal(fetchMock.mock.calls.length, 2);
    const [apiUrl, apiInit] = fetchMock.mock.calls[0];
    assert.equal(
      apiUrl,
      `https://api.github.com/repos/${SOURCE}/actions/artifacts/1/zip`,
    );
    assert.equal(apiInit.redirect, "manual");
    assert.equal(apiInit.headers.Authorization, "Bearer test-placeholder");
    const [signedUrl, signedInit] = fetchMock.mock.calls[1];
    assert.equal(String(signedUrl), "https://artifacts.example.invalid/signed");
    assert.equal(signedInit.headers, undefined);
    assert.equal(signedInit.redirect, "error");
  });

  test("an unsafe download redirect is rejected", async () => {
    for (const location of [
      "http://example.invalid/signed",
      "https://user:pass@example.invalid/signed",
      "not a url",
    ]) {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(null, { status: 302, headers: { location } }),
        );
      const api = new GitHub("test-placeholder", fetchMock);
      await assert.rejects(api.download(1), ValidationError, location);
      assert.equal(fetchMock.mock.calls.length, 1);
    }
  });

  test("a response over the size limit is rejected", async () => {
    LIMITS.bundle = 4;
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response("too large"));
    const api = new GitHub("test-placeholder", fetchMock);
    await assert.rejects(api.download(1), /size limit/);
  });

  test("an API error reports only the status", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("secret details", { status: 403 }));
    const api = new GitHub("test-placeholder", fetchMock);
    await assert.rejects(
      api.request(`/repos/${SOURCE}`),
      (error) =>
        error instanceof APIError &&
        error.status === 403 &&
        !error.message.includes("secret"),
    );
  });

  test("API listings are paginated", async () => {
    const api = new GitHub("test-placeholder", vi.fn());
    const request = vi
      .spyOn(api, "request")
      .mockResolvedValueOnce({ items: Array(100).fill(1) })
      .mockResolvedValueOnce({ items: [2] });
    assert.equal(
      (await api.items("/repos/test/repo/items", "items")).length,
      101,
    );
    assert.ok(request.mock.calls[1][0].endsWith("page=2"));
  });

  test("a missing token is rejected", () => {
    assert.throws(() => new GitHub(""), ValidationError);
  });
});

function startPublisher(scriptPath) {
  const result = spawnSync(process.execPath, [scriptPath], {
    encoding: "utf8",
    env: { PATH: process.env.PATH },
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(
    result.stderr,
    /Publisher must run on the trusted main workflow_run ref/,
  );
}

test("the publisher starts under plain Node.js and refuses an untrusted ref", () => {
  // CI never runs the publisher itself, because it runs only on main after a
  // capture. This checks that Node.js can load it without dependencies.
  startPublisher("scripts/publish-screenshots.ts");
});

test("the publisher also starts from a symlinked path", () => {
  const temp = mkdtempSync(path.join(tmpdir(), "publisher-"));
  try {
    symlinkSync(path.resolve("scripts"), path.join(temp, "scripts"));
    startPublisher(path.join(temp, "scripts", "publish-screenshots.ts"));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
