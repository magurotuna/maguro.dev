/** Local Workers-runtime regression tests. Never fetch archive/production origins. */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import matter from "gray-matter";
import { afterAll, beforeAll, test } from "vite-plus/test";
import { createTestHarness } from "wrangler";

const server = createTestHarness({
  workers: [{ configPath: "./wrangler.jsonc" }],
});
let origin;
beforeAll(async () => {
  if (!existsSync("dist-cloudflare/index.html")) {
    throw new Error(
      "dist-cloudflare/ is missing. Run `npm run build:cloudflare` first.",
    );
  }
  ({ url: origin } = await server.listen());
});
afterAll(async () => {
  await server.close();
});

async function get(path) {
  // Manual redirects are essential: archive destinations must never be fetched.
  return server.fetch(path, { redirect: "manual" });
}

async function expectRedirect(path, destination, status = 301) {
  const response = await get(path);
  assert.equal(response.status, status, path);
  assert.equal(
    new URL(response.headers.get("location"), origin).href,
    new URL(destination, origin).href,
    path,
  );
  await response.body?.cancel();
}

test("every legacy redirect keeps its status, destination, nested splat and query", async () => {
  const rules = readFileSync("public/_redirects", "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  assert.ok(
    rules.length > 200,
    "expected the complete generated redirect inventory",
  );
  for (const rule of rules) {
    const [source, target, code] = rule.split(/\s+/);
    const splat = "nested/image.png";
    const path = source.replace("*", splat);
    const destination = target.replace(":splat", splat);
    await expectRedirect(path, destination, Number(code.replace("!", "")));
    const query = "?utm_source=migration&ref=a%2Fb";
    await expectRedirect(
      path + query,
      destination + query,
      Number(code.replace("!", "")),
    );
  }
});

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function listBuiltPostSlugs(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && existsSync(`${dir}/${entry.name}/index.html`),
    )
    .map((entry) => entry.name)
    .sort();
}

function listExpectedPublishedSlugs(contentDir) {
  if (!existsSync(contentDir)) return [];
  return readdirSync(contentDir)
    .filter((file) => file.endsWith(".mdx"))
    .filter((file) => {
      const { data } = matter(readFileSync(`${contentDir}/${file}`, "utf8"));
      return !data.draft;
    })
    .map((file) => file.replace(/\.mdx$/, ""))
    .sort();
}

function extractSitemapUrlBlock(sitemapXml, locUrl) {
  const escapedLoc = escapeRegExp(locUrl);
  return sitemapXml.match(
    new RegExp(`<url><loc>${escapedLoc}</loc>[\\s\\S]*?</url>`),
  )?.[0];
}

test("HTML directory pages have trailing slashes, while file endpoints do not", async () => {
  const [post] = JSON.parse(readFileSync("data/preserved-posts.json", "utf8"));
  const enSlugs = listExpectedPublishedSlugs("src/content/blog-en");
  for (const path of [
    "/about",
    `/blog/${post}`,
    "/tags",
    "/tags/rust",
    ...enSlugs.map((slug) => `/en/blog/${slug}`),
  ]) {
    await expectRedirect(path, `${path}/`, 307);
    await expectRedirect(`${path}?a=1`, `${path}/?a=1`, 307);
    const response = await get(`${path}/`);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type"), /text\/html/, path);
    await response.body?.cancel();
  }
  for (const path of [
    "/",
    "/rss.xml",
    "/sitemap-index.xml",
    "/sitemap-0.xml",
    "/robots.txt",
  ]) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    await response.body?.cancel();
  }
  for (const entry of readdirSync("dist-cloudflare/og", {
    recursive: true,
    encoding: "utf8",
  })
    .map((name) => name.replaceAll("\\", "/"))
    .filter((name) => name.endsWith(".png"))
    .sort()) {
    const response = await get(`/og/${entry}`);
    assert.equal(response.status, 200, entry);
    assert.match(response.headers.get("content-type"), /image\/png/, entry);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.deepEqual(
      bytes.subarray(0, 8),
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      entry,
    );
  }
});

test("missing paths use the Astro 404 page and redirect sources are not served", async () => {
  for (const path of [
    "/does-not-exist",
    "/nested/does-not-exist/",
    "/en/blog/missing/",
    "/og/missing.png",
    "/og/en/missing.png",
    "/_redirects",
    "/_redirects.static",
  ]) {
    const response = await get(path);
    assert.equal(response.status, 404, path);
    assert.match(await response.text(), /Page not found\./, path);
  }
});

test("blog language metadata, hreflang pairing, and Japanese listing isolation", async () => {
  const expectedJaSlugs = listExpectedPublishedSlugs("src/content/blog");
  const expectedEnSlugs = listExpectedPublishedSlugs("src/content/blog-en");
  const builtJaSlugs = listBuiltPostSlugs("dist-cloudflare/blog");
  const builtEnSlugs = listBuiltPostSlugs("dist-cloudflare/en/blog");
  assert.deepEqual(builtJaSlugs, expectedJaSlugs);
  assert.deepEqual(builtEnSlugs, expectedEnSlugs);

  const builtEnOgSlugs = existsSync("dist-cloudflare/og/en")
    ? readdirSync("dist-cloudflare/og/en")
        .filter((file) => file.endsWith(".png"))
        .map((file) => file.replace(/\.png$/, ""))
        .sort()
    : [];
  assert.deepEqual(builtEnOgSlugs, expectedEnSlugs);

  const enSlugSet = new Set(expectedEnSlugs);
  const [homeHtml, rssXml, sitemapXml] = await Promise.all([
    get("/").then((r) => r.text()),
    get("/rss.xml").then((r) => r.text()),
    get("/sitemap-0.xml").then((r) => r.text()),
  ]);
  assert.doesNotMatch(homeHtml, /\/en\/blog\//);
  assert.doesNotMatch(rssXml, /\/en\/blog\//);
  assert.doesNotMatch(sitemapXml, /\/og\//);

  const untranslated = builtJaSlugs.find((slug) => !enSlugSet.has(slug));
  if (untranslated) {
    const untranslatedRes = await get(`/blog/${untranslated}/`);
    assert.equal(untranslatedRes.status, 200);
    const untranslatedHtml = await untranslatedRes.text();
    const escapedUntranslated = escapeRegExp(untranslated);
    assert.match(untranslatedHtml, /<html\b[^>]*\blang="ja"/);
    assert.match(
      untranslatedHtml,
      new RegExp(
        `<link\\b[^>]*\\brel="canonical"[^>]*\\bhref="https://maguro\\.dev/blog/${escapedUntranslated}/"`,
      ),
    );
    assert.match(
      untranslatedHtml,
      new RegExp(
        `<meta\\b[^>]*\\bproperty="og:image"[^>]*\\bcontent="https://maguro\\.dev/og/${escapedUntranslated}\\.png"`,
      ),
    );
    assert.doesNotMatch(untranslatedHtml, /<link\b[^>]*\bhreflang=/);
    assert.doesNotMatch(untranslatedHtml, /class="post-lang-switch"/);
    assert.match(untranslatedHtml, /class="[^"]*\bdiscord-invite\b/);
    assert.match(untranslatedHtml, /href="\/discord"/);
    const untranslatedUrlBlock = extractSitemapUrlBlock(
      sitemapXml,
      `https://maguro.dev/blog/${untranslated}/`,
    );
    assert.ok(untranslatedUrlBlock, `sitemap block for ${untranslated}`);
    assert.doesNotMatch(untranslatedUrlBlock, /<xhtml:link\b/);

    const [missingEnPage, missingEnOg] = await Promise.all([
      get(`/en/blog/${untranslated}/`),
      get(`/og/en/${untranslated}.png`),
    ]);
    assert.equal(missingEnPage.status, 404);
    assert.equal(missingEnOg.status, 404);
    await Promise.all([
      missingEnPage.body?.cancel(),
      missingEnOg.body?.cancel(),
    ]);
  }

  for (const slug of expectedEnSlugs) {
    const jaUrl = `https://maguro.dev/blog/${slug}/`;
    const enUrl = `https://maguro.dev/en/blog/${slug}/`;

    const [jaRes, enRes, ogRes] = await Promise.all([
      get(`/blog/${slug}/`),
      get(`/en/blog/${slug}/`),
      get(`/og/en/${slug}.png`),
    ]);
    assert.equal(jaRes.status, 200, `JA edition ${slug}`);
    assert.equal(enRes.status, 200, `EN edition ${slug}`);
    assert.equal(ogRes.status, 200, `EN OG image ${slug}`);
    assert.match(ogRes.headers.get("content-type"), /image\/png/, slug);

    const [jaHtml, enHtml, ogBytes] = await Promise.all([
      jaRes.text(),
      enRes.text(),
      ogRes.arrayBuffer(),
    ]);
    assert.deepEqual(
      Buffer.from(ogBytes).subarray(0, 8),
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      `EN OG PNG header (${slug})`,
    );

    // Language attributes and self-referencing canonicals
    const escapedJaUrl = escapeRegExp(jaUrl);
    const escapedEnUrl = escapeRegExp(enUrl);
    const escapedSlug = escapeRegExp(slug);
    assert.match(jaHtml, /<html\b[^>]*\blang="ja"/, slug);
    assert.match(enHtml, /<html\b[^>]*\blang="en"/, slug);
    assert.match(
      jaHtml,
      new RegExp(
        `<link\\b[^>]*\\brel="canonical"[^>]*\\bhref="${escapedJaUrl}"`,
      ),
      slug,
    );
    assert.match(
      enHtml,
      new RegExp(
        `<link\\b[^>]*\\brel="canonical"[^>]*\\bhref="${escapedEnUrl}"`,
      ),
      slug,
    );

    // Reciprocal absolute hreflang links on both editions
    for (const [label, html] of [
      ["JA", jaHtml],
      ["EN", enHtml],
    ]) {
      assert.match(
        html,
        new RegExp(
          `<link\\b[^>]*\\brel="alternate"[^>]*\\bhreflang="ja"[^>]*\\bhref="${escapedJaUrl}"`,
        ),
        `${label} hreflang=ja (${slug})`,
      );
      assert.match(
        html,
        new RegExp(
          `<link\\b[^>]*\\brel="alternate"[^>]*\\bhreflang="en"[^>]*\\bhref="${escapedEnUrl}"`,
        ),
        `${label} hreflang=en (${slug})`,
      );
    }

    // Localized OG images, relative switcher links, and English share URLs
    assert.match(
      jaHtml,
      new RegExp(
        `property="og:image"[^>]*content="https://maguro\\.dev/og/${escapedSlug}\\.png"`,
      ),
      slug,
    );
    assert.match(
      enHtml,
      new RegExp(
        `property="og:image"[^>]*content="https://maguro\\.dev/og/en/${escapedSlug}\\.png"`,
      ),
      slug,
    );
    assert.match(jaHtml, new RegExp(`href="/en/blog/${escapedSlug}/"`), slug);
    assert.match(enHtml, new RegExp(`href="/blog/${escapedSlug}/"`), slug);
    assert.match(
      enHtml,
      new RegExp(`data-url="${escapedEnUrl}"`),
      `EN copy share URL (${slug})`,
    );
    assert.match(
      enHtml,
      new RegExp(escapeRegExp(encodeURIComponent(enUrl))),
      `EN X share URL (${slug})`,
    );
    assert.match(
      enHtml,
      new RegExp(
        `https://b\\.hatena\\.ne\\.jp/entry/s/maguro\\.dev/en/blog/${escapedSlug}/`,
      ),
      `EN Hatena share URL (${slug})`,
    );

    // English post header must not emit dead links to Japanese-only /tags/ pages
    const enHeader = enHtml.match(
      /<header\b[^>]*class="post-header"[^>]*>[\s\S]*?<\/header>/,
    )?.[0];
    assert.ok(enHeader, `expected .post-header on EN page (${slug})`);
    assert.doesNotMatch(enHeader, /href="\/tags\//, `EN header tags (${slug})`);

    // Discord invite appears only on Japanese posts, not English editions
    const jaFooter = jaHtml.match(
      /<footer\b[^>]*class="post-footer"[^>]*>[\s\S]*?<\/footer>/,
    )?.[0];
    const enFooter = enHtml.match(
      /<footer\b[^>]*class="post-footer"[^>]*>[\s\S]*?<\/footer>/,
    )?.[0];
    assert.ok(jaFooter, `expected .post-footer on JA page (${slug})`);
    assert.ok(enFooter, `expected .post-footer on EN page (${slug})`);
    assert.match(
      jaFooter,
      /class="[^"]*\bdiscord-invite\b/,
      `JA footer Discord invite (${slug})`,
    );
    assert.match(
      jaFooter,
      /href="\/discord"/,
      `JA footer Discord link (${slug})`,
    );
    assert.doesNotMatch(
      enFooter,
      /class="[^"]*\bdiscord-invite\b/,
      `EN footer must omit Discord invite (${slug})`,
    );
    assert.doesNotMatch(
      enFooter,
      /href="\/discord"/,
      `EN footer must omit Discord link (${slug})`,
    );

    // Sitemap contains both editions with reciprocal xhtml:link alternates in each <url>
    for (const [label, locUrl] of [
      ["JA", jaUrl],
      ["EN", enUrl],
    ]) {
      const urlBlock = extractSitemapUrlBlock(sitemapXml, locUrl);
      assert.ok(urlBlock, `sitemap ${label} <url> (${slug})`);
      assert.ok(
        urlBlock.includes(
          `<xhtml:link rel="alternate" hreflang="ja" href="${jaUrl}"/>`,
        ),
        `sitemap ${label} hreflang=ja (${slug})`,
      );
      assert.ok(
        urlBlock.includes(
          `<xhtml:link rel="alternate" hreflang="en" href="${enUrl}"/>`,
        ),
        `sitemap ${label} hreflang=en (${slug})`,
      );
    }
  }
});

test("Work section links to the freshly built PDF on the same origin", async () => {
  const about = await get("/about/");
  assert.equal(about.status, 200);
  const link = (await about.text()).match(
    /<h2\b[^>]*>Work<\/h2>\s*<p\b[^>]*>\s*<a\b[^>]*href="([^"]+)"[^>]*>Resume \(PDF\)<\/a>\s*<\/p>/,
  );
  assert.ok(link, "expected Resume (PDF) directly below the Work heading");
  assert.equal(link[1], "/resume.pdf");
  assert.equal(new URL(link[1], origin).origin, new URL(origin).origin);

  const pdf = await get(link[1]);
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers.get("content-type"), /^application\/pdf(?:;|$)/);
  const bytes = Buffer.from(await pdf.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
  assert.deepEqual(bytes, readFileSync("dist-cloudflare/resume.pdf"));
});

test("Discord invite shortcut redirects to the server with 302", async () => {
  for (const path of ["/discord", "/discord/"]) {
    await expectRedirect(path, "https://discord.gg/PjAVSJGB9V", 302);
  }
});
