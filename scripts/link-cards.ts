/**
 * Updates `.link-card-cache.json` for every standalone URL in blog posts.
 *
 *   vpx scripts/link-cards.ts            fetch URLs missing from the cache
 *   vpx scripts/link-cards.ts --refresh  refetch every URL
 *   vpx scripts/link-cards.ts --strict   fail if any URL could not be fetched
 *   vpx scripts/link-cards.ts --check    fail if any URL is missing from the
 *                                        cache, without network access (CI)
 *
 * URLs no longer used by any post are removed from the cache, and their
 * downloaded images from `public/link-card-images/`. Entries made before images
 * were downloaded (with a remote image URL) are refetched.
 */
import { existsSync, realpathSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import matter from "gray-matter";
import type { Element } from "hast";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import {
  fetchLinkCardMetadata,
  IMAGE_DIR,
  loadCache,
  localImagePath,
  saveCache,
} from "../src/lib/link-card-metadata.ts";
import {
  findStandaloneUrl,
  findTweetId,
  isOwnSite,
} from "../src/plugins/rehype-link-card.ts";

export interface ContentDirSpec {
  label: string;
  dir: string;
  required?: boolean;
}

export const DEFAULT_CONTENT_DIRS: readonly ContentDirSpec[] = [
  {
    label: "blog",
    dir: path.resolve(process.cwd(), "src/content/blog"),
    required: true,
  },
  {
    label: "blog-en",
    dir: path.resolve(process.cwd(), "src/content/blog-en"),
    required: false,
  },
];

export async function collectUrls(
  contentDirs: readonly ContentDirSpec[] = DEFAULT_CONTENT_DIRS,
): Promise<Map<string, string[]>> {
  const processor = unified()
    .use(remarkParse)
    .use(remarkMdx)
    .use(remarkGfm)
    .use(remarkMath)
    .use(remarkRehype);
  const urls = new Map<string, string[]>();
  for (const { label, dir, required } of contentDirs) {
    if (!existsSync(dir)) {
      if (required) {
        throw new Error(`Missing required content directory: ${dir}`);
      }
      continue;
    }
    for (const file of (await readdir(dir)).sort()) {
      if (!file.endsWith(".mdx") && !file.endsWith(".md")) continue;
      const source = await readFile(path.join(dir, file), "utf-8");
      const { content } = matter(source);
      const tree = await processor.run(processor.parse(content));
      visit(tree, "element", (node: Element) => {
        const url = findStandaloneUrl(node);
        if (url && !findTweetId(url) && !isOwnSite(url))
          urls.set(url, [...(urls.get(url) ?? []), `${label}/${file}`]);
      });
    }
  }
  return urls;
}

async function main() {
  const refresh = process.argv.includes("--refresh");
  const strict = process.argv.includes("--strict");
  const check = process.argv.includes("--check");

  const urls = await collectUrls();
  const oldCache = loadCache();

  if (check) {
    const missing = [...urls].filter(([url]) => {
      const metadata = oldCache[url];
      if (!metadata) return true;
      const file = localImagePath(metadata.image);
      return metadata.image !== null && (file === null || !existsSync(file));
    });
    if (missing.length > 0) {
      console.error(
        `Missing from .link-card-cache.json or public/link-card-images (run \`npm run link-cards\` and commit it):\n  ${missing
          .map(([url, files]) => `${url} (${files.join(", ")})`)
          .join("\n  ")}`,
      );
      process.exit(1);
    }
    console.log(`All ${urls.size} link card(s) are cached.`);
    process.exit(0);
  }
  const cache: typeof oldCache = {};
  const failures: string[] = [];

  for (const [url, files] of urls) {
    let metadata = refresh ? undefined : oldCache[url];
    const file = localImagePath(metadata?.image ?? null);
    if (metadata?.image && (file === null || !existsSync(file))) {
      metadata = undefined;
    }
    if (!metadata) {
      console.log(`Fetching ${url} (${files.join(", ")})`);
      metadata = await fetchLinkCardMetadata(url);
    }
    cache[url] = metadata;
    if (metadata.failed) failures.push(`${url} (${files.join(", ")})`);
  }

  await saveCache(cache);

  const usedImages = new Set(
    Object.values(cache).map((metadata) => localImagePath(metadata.image)),
  );
  if (existsSync(IMAGE_DIR)) {
    for (const file of await readdir(IMAGE_DIR)) {
      const filePath = path.join(IMAGE_DIR, file);
      if (!usedImages.has(filePath)) await rm(filePath);
    }
  }
  console.log(`Saved ${urls.size} link card(s).`);

  if (failures.length > 0) {
    console.warn(`Could not fetch metadata for:\n  ${failures.join("\n  ")}`);
    if (strict) process.exit(1);
  }
}

if (
  process.argv[1] &&
  // Node.js resolves symlinks in the path of the main module, so compare real
  // paths. Otherwise a symlinked path would skip main() and exit with code 0.
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
