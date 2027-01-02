import { getCollection, type CollectionEntry } from "astro:content";
import { indexPairedPosts, type PairedBlogState } from "./i18n";

export type BlogPost = CollectionEntry<"blog"> | CollectionEntry<"blogEn">;

export async function getVisibleBlogState(): Promise<
  PairedBlogState<CollectionEntry<"blog">, CollectionEntry<"blogEn">>
> {
  const [jaAll, enAll] = await Promise.all([
    getCollection("blog"),
    getCollection("blogEn"),
  ]);
  return indexPairedPosts(jaAll, enAll, import.meta.env.DEV);
}
