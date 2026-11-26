import { createElement, memo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

const components = {
  h1: "h3",
  h2: "h4",
  h3: "h5",
  h4: "h6",
  h5: "h6",
  img: ({ alt }) => alt || null,
  a({ href, children }) {
    let url;
    try { url = new URL(href); } catch { return children; }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return children;
    return createElement("a", { href: url.href, target: "_blank", rel: "noopener noreferrer" }, children);
  },
  pre: ({ children }) => createElement("pre", { tabIndex: 0 }, children),
  table: ({ children }) => createElement("div", {
    className: "answer-table", tabIndex: 0, role: "region", "aria-label": "Response table",
  }, createElement("table", null, children)),
};
const plugins = [remarkGfm];

export const MarkdownAnswer = memo(function MarkdownAnswer({ text, label, truncated = false }) {
  return createElement("section", { className: "completed-answer", "aria-label": label },
    createElement(Markdown, { skipHtml: true, remarkPlugins: plugins, components }, text),
    truncated && createElement("p", { className: "muted" }, "Response truncated."),
  );
});

export const LogOutput = memo(function LogOutput({ event }) {
  const { kind, payload } = event;
  if (kind === "delta") {
    return payload.truncated ? payload.text + "\n\n[Response truncated]" : payload.text;
  }
  if (kind !== "done" || !payload.result) return null;

  return createElement(MarkdownAnswer, {
    text: payload.result, label: "Completed answer", truncated: payload.truncated,
  });
});
