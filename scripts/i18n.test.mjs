import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import sitemap from "@astrojs/sitemap";
import { test } from "vite-plus/test";
import {
  buildAlternates,
  estimateReadingTime,
  indexPairedPosts,
  langFromCollection,
  ogPath,
  postPath,
  SITEMAP_I18N,
} from "../src/lib/i18n.ts";
import {
  getTitleFontSize,
  normalizeOgTitle,
  renderOgImage,
} from "../src/lib/og-image.ts";
import { collectUrls } from "./link-cards.ts";

const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

test("path and alternate helpers derive localized URLs consistently", () => {
  assert.equal(langFromCollection("blog"), "ja");
  assert.equal(langFromCollection("blogEn"), "en");
  assert.equal(postPath("ja", "vitest"), "/blog/vitest/");
  assert.equal(postPath("en", "vitest"), "/en/blog/vitest/");
  assert.equal(ogPath("ja", "vitest"), "/og/vitest.png");
  assert.equal(ogPath("en", "vitest"), "/og/en/vitest.png");
  assert.deepEqual(buildAlternates("vitest", "https://maguro.dev"), [
    { hreflang: "ja", href: "https://maguro.dev/blog/vitest/" },
    { hreflang: "en", href: "https://maguro.dev/en/blog/vitest/" },
  ]);
});

test("indexPairedPosts filters drafts by environment and rejects orphan English posts", () => {
  const ja = [
    { id: "published-pair", data: { draft: false } },
    { id: "ja-only", data: { draft: false } },
    { id: "draft-pair", data: { draft: true } },
    { id: "en-draft-only", data: { draft: false } },
  ];
  const en = [
    { id: "published-pair", data: { draft: false } },
    { id: "draft-pair", data: { draft: true } },
    { id: "en-draft-only", data: { draft: true } },
  ];

  const prod = indexPairedPosts(ja, en, false);
  assert.deepEqual(
    prod.jaPosts.map((p) => p.id),
    ["published-pair", "ja-only", "en-draft-only"],
  );
  assert.deepEqual(
    prod.enPosts.map((p) => p.id),
    ["published-pair"],
  );
  assert.equal(prod.enIds.has("published-pair"), true);
  assert.equal(prod.enIds.has("en-draft-only"), false);

  const dev = indexPairedPosts(ja, en, true);
  assert.equal(dev.enIds.has("draft-pair"), true);
  assert.equal(dev.enIds.has("en-draft-only"), true);

  // Published English with draft Japanese fails in production but works in dev
  assert.throws(
    () =>
      indexPairedPosts(
        [{ id: "mismatch", data: { draft: true } }],
        [{ id: "mismatch", data: { draft: false } }],
        false,
      ),
    /no matching visible Japanese post/,
  );
  assert.doesNotThrow(() =>
    indexPairedPosts(
      [{ id: "mismatch", data: { draft: true } }],
      [{ id: "mismatch", data: { draft: false } }],
      true,
    ),
  );

  // Orphan English post (typo slug) fails in both production and dev
  for (const isDev of [false, true]) {
    assert.throws(
      () =>
        indexPairedPosts(
          [{ id: "actual-slug", data: { draft: false } }],
          [{ id: "typo-slug", data: { draft: false } }],
          isDev,
        ),
      /typo-slug/,
    );
  }
});

test("estimateReadingTime counts Japanese characters and English words including inline code", () => {
  assert.equal(estimateReadingTime("あ".repeat(1300), "ja"), 2);
  assert.equal(estimateReadingTime("短い", "ja"), 1);

  const enBody = [
    'import Foo from "../../components/Foo.astro";',
    'import "./side-effect.css";',
    "export const meta = 1;",
    "",
    "# Speeding Up Vitest",
    "",
    "```ts",
    "const ignored = Array.from({ length: 500 }, () => 'code');",
    "```",
    "",
    // Angle brackets in inline code and wrapped prose starting with "import" or "export"
    // must not delete intermediate paragraphs or prose lines.
    "Check `scrollDelta < 0` before continuing.",
    "",
    "import modules faster when workers reuse caches[^note].",
    "export metrics cleanly after the suite finishes.",
    "",
    Array.from({ length: 440 }, (_, i) =>
      i % 10 === 0 ? "`vmForks`" : "word",
    ).join(" "),
    "",
    "Then compare `scrollDelta > 5` with a `<Widget />` tag.",
    "",
    `[^note]: ${Array.from({ length: 500 }, () => "footnote").join(" ")}`,
  ].join("\n");
  assert.equal(estimateReadingTime(enBody, "en"), 2);
  assert.equal(estimateReadingTime("Short note.", "en"), 1);
});

test("renderOgImage produces valid PNGs for Japanese and English titles", async () => {
  assert.equal(getTitleFontSize("短いタイトル", "ja"), "62px");
  assert.equal(getTitleFontSize("あ".repeat(36), "ja"), "54px");
  assert.equal(
    getTitleFontSize("Speed Up Vitest With Config Only", "en"),
    "62px",
  );
  assert.equal(
    getTitleFontSize(
      "Speeding Up Vitest Through Configuration Alone: Real OSS Benchmarks",
      "en",
    ),
    "54px",
  );
  assert.equal(
    getTitleFontSize(
      "Speeding Up Vitest Through Configuration Alone: Real-World OSS Benchmarks and Practical Pitfalls",
      "en",
    ),
    "46px",
  );

  for (const [lang, title] of [
    ["ja", "設定だけで Vitest を速くする"],
    ["en", "Speeding Up Vitest Through Configuration Alone"],
    ["en", "Debugging ERR_WORKER_UNSUPPORTED_OPERATION"],
  ]) {
    const png = await renderOgImage({
      title,
      date: new Date("2026-04-20"),
      lang,
    });
    assert.deepEqual(Buffer.from(png.subarray(0, 8)), PNG_MAGIC, lang);
  }

  // Zero-width spaces in titles must be stripped before sizing and Satori rendering
  assert.equal(
    normalizeOgTitle("何もしてないのに example\u200B.com が壊れた"),
    "何もしてないのに example.com が壊れた",
  );
  assert.equal(getTitleFontSize(`${"あ".repeat(35)}\u200B`, "ja"), "62px");
  const date = new Date("2026-02-15");
  const [withZwsp, withoutZwsp] = await Promise.all([
    renderOgImage({
      title: "何もしてないのに example\u200B.com が壊れた",
      date,
      lang: "ja",
    }),
    renderOgImage({
      title: "何もしてないのに example.com が壊れた",
      date,
      lang: "ja",
    }),
  ]);
  assert.deepEqual(withZwsp, withoutZwsp);
});

test("@astrojs/sitemap with SITEMAP_I18N emits reciprocal alternates only for paired posts", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "maguro-sitemap-i18n-"));
  try {
    const plugin = sitemap({
      i18n: {
        defaultLocale: SITEMAP_I18N.defaultLocale,
        locales: { ...SITEMAP_I18N.locales },
      },
    });
    await plugin.hooks["astro:config:done"]({
      config: {
        site: "https://maguro.dev",
        base: "/",
        trailingSlash: "ignore",
        build: { format: "directory" },
      },
    });
    await plugin.hooks["astro:routes:resolved"]({ routes: [] });
    await plugin.hooks["astro:build:done"]({
      dir: pathToFileURL(`${outDir}/`),
      pages: [
        { pathname: "" },
        { pathname: "blog/ja-only/" },
        { pathname: "blog/paired/" },
        { pathname: "en/blog/paired/" },
      ],
      logger: { info() {}, warn() {}, error() {} },
    });

    const xml = readFileSync(join(outDir, "sitemap-0.xml"), "utf8");
    const jaPaired = xml.match(
      /<url><loc>https:\/\/maguro\.dev\/blog\/paired\/<\/loc>[\s\S]*?<\/url>/,
    )?.[0];
    const enPaired = xml.match(
      /<url><loc>https:\/\/maguro\.dev\/en\/blog\/paired\/<\/loc>[\s\S]*?<\/url>/,
    )?.[0];
    const jaOnly = xml.match(
      /<url><loc>https:\/\/maguro\.dev\/blog\/ja-only\/<\/loc>[\s\S]*?<\/url>/,
    )?.[0];

    assert.ok(jaPaired && enPaired && jaOnly);
    for (const block of [jaPaired, enPaired]) {
      assert.ok(
        block.includes(
          '<xhtml:link rel="alternate" hreflang="ja" href="https://maguro.dev/blog/paired/"/>',
        ),
      );
      assert.ok(
        block.includes(
          '<xhtml:link rel="alternate" hreflang="en" href="https://maguro.dev/en/blog/paired/"/>',
        ),
      );
    }
    assert.doesNotMatch(jaOnly, /<xhtml:link\b/);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("link-cards collectUrls merges JA and optional EN directories and tolerates missing EN dir", async () => {
  const root = mkdtempSync(join(tmpdir(), "maguro-link-cards-"));
  try {
    const jaDir = join(root, "blog");
    const enDir = join(root, "blog-en");
    const missingDir = join(root, "does-not-exist");
    mkdirSync(jaDir);
    mkdirSync(enDir);

    writeFileSync(
      join(jaDir, "post.mdx"),
      '---\ntitle: "How Vec<T> handles { isolate: false }"\ndate: 2026-01-01\ndescription: "Generic <Item = T> notes"\n---\n\nhttps://example.com/shared\n\nhttps://example.com/ja-only\n',
    );
    writeFileSync(
      join(enDir, "post.mdx"),
      "---\ntitle: EN\ndate: 2026-01-01\n---\n\nhttps://example.com/shared\n\nhttps://example.com/en-only\n",
    );

    const combined = await collectUrls([
      { label: "blog", dir: jaDir, required: true },
      { label: "blog-en", dir: enDir, required: false },
    ]);
    assert.deepEqual(combined.get("https://example.com/shared"), [
      "blog/post.mdx",
      "blog-en/post.mdx",
    ]);
    assert.deepEqual(combined.get("https://example.com/ja-only"), [
      "blog/post.mdx",
    ]);
    assert.deepEqual(combined.get("https://example.com/en-only"), [
      "blog-en/post.mdx",
    ]);

    const withoutEn = await collectUrls([
      { label: "blog", dir: jaDir, required: true },
      { label: "blog-en", dir: missingDir, required: false },
    ]);
    assert.equal(withoutEn.size, 2);
    assert.equal(withoutEn.has("https://example.com/en-only"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
