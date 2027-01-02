export type PostLang = "ja" | "en";
export type PostCollection = "blog" | "blogEn";

export interface AlternateLink {
  hreflang: PostLang;
  href: string;
}

export interface PostLike {
  id: string;
  data: {
    draft: boolean;
  };
}

export const SITEMAP_I18N = {
  defaultLocale: "ja",
  locales: {
    ja: "ja",
    en: "en",
  },
} as const;

const CHARS_PER_MINUTE_JA = 650;
const WORDS_PER_MINUTE_EN = 225;

export function langFromCollection(collection: PostCollection): PostLang {
  return collection === "blogEn" ? "en" : "ja";
}

export function postPath(lang: PostLang, slug: string): string {
  return lang === "en" ? `/en/blog/${slug}/` : `/blog/${slug}/`;
}

export function ogPath(lang: PostLang, slug: string): string {
  return lang === "en" ? `/og/en/${slug}.png` : `/og/${slug}.png`;
}

export function buildAlternates(
  slug: string,
  site: URL | string,
): AlternateLink[] {
  return [
    { hreflang: "ja", href: new URL(postPath("ja", slug), site).href },
    { hreflang: "en", href: new URL(postPath("en", slug), site).href },
  ];
}

export function isVisiblePost(post: PostLike, isDev: boolean): boolean {
  return !post.data.draft || isDev;
}

export interface PairedBlogState<TJa extends PostLike, TEn extends PostLike> {
  jaPosts: TJa[];
  enPosts: TEn[];
  jaIds: Set<string>;
  enIds: Set<string>;
}

/**
 * Filter both collections by publication visibility and verify that every
 * visible English post has a visible Japanese counterpart.
 *
 * Until an `/en/` index page exists, an English post without a Japanese pair
 * has no inbound navigation link, so failing fast prevents shipping orphan
 * routes or broken language switchers.
 */
export function indexPairedPosts<TJa extends PostLike, TEn extends PostLike>(
  jaAll: readonly TJa[],
  enAll: readonly TEn[],
  isDev: boolean,
): PairedBlogState<TJa, TEn> {
  const jaPosts = jaAll.filter((post) => isVisiblePost(post, isDev));
  const enPosts = enAll.filter((post) => isVisiblePost(post, isDev));
  const jaIds = new Set(jaPosts.map((post) => post.id));
  const enIds = new Set(enPosts.map((post) => post.id));

  for (const post of enPosts) {
    if (!jaIds.has(post.id)) {
      throw new Error(
        `English post "${post.id}" has no matching visible Japanese post at src/content/blog/${post.id}.mdx.`,
      );
    }
  }

  return { jaPosts, enPosts, jaIds, enIds };
}

export function estimateReadingTime(body: string, lang: PostLang): number {
  if (lang === "ja") {
    const readableText = body
      // Remove fenced code blocks first
      .replace(/```[\s\S]*?```/g, "")
      // Remove inline code
      .replace(/`[^`]+`/g, "")
      // Convert markdown links to just their text: [text](url) → text
      .replace(/\[([^\]]*)\]\([^)]+\)/g, "$1")
      // Remove HTML/MDX tags
      .replace(/<[^>]+>/g, "")
      // Remove footnote references [^1]
      .replace(/\[\^[^\]]+\]/g, "")
      // Remove footnote definitions [^1]: ...
      .replace(/^\[\^[^\]]+\]:.*$/gm, "")
      // Remove heading markers
      .replace(/^#+\s*/gm, "")
      // Collapse multiple newlines
      .replace(/\n{2,}/g, "\n");
    const charCount = readableText.trim().length;
    return Math.max(1, Math.round(charCount / CHARS_PER_MINUTE_JA));
  }

  const readableText = body
    // Remove fenced code blocks first
    .replace(/```[\s\S]*?```/g, "")
    // Remove top-level MDX import/export statements without matching wrapped prose
    .replace(
      /^(?:import\s+(?:["'][^"']+["']|[\w*{].*\s+from\s+["'][^"']+["'])|export\s+(?:default\b|(?:const|let|var|function|class|type|interface)\s+[A-Za-z_$]|(?:\{|\*)\s*)).*$/gm,
      "",
    )
    // Remove footnote definitions before references so definition prose is excluded
    .replace(/^\[\^[^\]]+\]:.*$/gm, "")
    // Remove footnote references [^1]
    .replace(/\[\^[^\]]+\]/g, "")
    // Keep inline code identifiers while neutralizing angle brackets before tag stripping
    .replace(/`([^`]+)`/g, (_, code: string) => code.replace(/[<>]/g, " "))
    // Convert markdown links to just their text: [text](url) → text
    .replace(/\[([^\]]*)\]\([^)]+\)/g, "$1")
    // Remove HTML/MDX tags without consuming comparisons like `x < y` across paragraphs
    .replace(/<\/?[A-Za-z][^>]*>/g, " ")
    // Remove markdown table separator rows
    .replace(/^\|?[\s:-]+\|[\s|:-]*$/gm, "")
    // Remove heading markers and table pipes
    .replace(/^#+\s*/gm, "")
    .replace(/\|/g, " ");
  const wordCount = readableText
    .trim()
    .split(/\s+/)
    .filter((token) => /[A-Za-z0-9]/.test(token)).length;
  return Math.max(1, Math.round(wordCount / WORDS_PER_MINUTE_EN));
}
