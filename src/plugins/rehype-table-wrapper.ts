import type { Root, Element } from "hast";
import { SKIP, visit } from "unist-util-visit";

/**
 * Rehype plugin that wraps each table element in a scrollable container
 * so wide tables scroll horizontally on narrow viewports.
 */
export default function rehypeTableWrapper() {
  return (tree: Root) => {
    visit(tree, "element", (node: Element, index, parent) => {
      if (node.tagName !== "table" || !parent || typeof index !== "number") {
        return;
      }

      if (
        parent.type === "element" &&
        parent.tagName === "div" &&
        Array.isArray(parent.properties?.className) &&
        parent.properties.className.includes("table-wrapper")
      ) {
        return;
      }

      const wrapper: Element = {
        type: "element",
        tagName: "div",
        properties: { className: ["table-wrapper"] },
        children: [node],
      };

      parent.children[index] = wrapper;
      return SKIP;
    });
  };
}
