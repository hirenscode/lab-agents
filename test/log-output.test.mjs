import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LogOutput } from "../ui/src/log-output.mjs";

function render(kind, payload) {
  return renderToStaticMarkup(createElement(LogOutput, { event: { kind, payload } }));
}

const fence = String.fromCharCode(96).repeat(3);
const report = [
  "# Forecast", "", "**Current conditions**", "", "- Clear", "- Light wind", "",
  "| Day | High |", "| --- | --- |", "| Thursday | 62°F |", "",
  fence + "text", "Clear skies", fence,
].join("\n");

test("only a completed reply produces Markdown elements", () => {
  const inProgress = render("delta", { text: report });
  assert.equal(inProgress, report);
  assert.equal(render("failed", { result: report }), "");
  assert.equal(render("done", {}), "");

  const completed = render("done", { result: report });
  assert.match(completed, /<h3>Forecast<\/h3>/);
  assert.match(completed, /<strong>Current conditions<\/strong>/);
  assert.match(completed, /<ul>\s*<li>Clear<\/li>\s*<li>Light wind<\/li>\s*<\/ul>/);
  assert.match(completed, /<table>.*<td>Thursday<\/td><td>62°F<\/td>/s);
  assert.match(completed, /<pre[^>]*><code[^>]*>Clear skies/);
});

test("completed Markdown strips raw HTML and uses image alt text and safe links", () => {
  const markdown = [
    "<script>alert(1)</script>", "", "<img src=\"https://example.org/raw\">", "",
    "![External map](https://example.org/image)", "",
    "[Safe link](https://example.org/forecast) [Unsafe script](javascript:alert%281%29) [App route](#agents)",
  ].join("\n");
  const completed = render("done", { result: markdown, truncated: true });
  assert.doesNotMatch(completed, /<script|<img|javascript:|href="#agents"|example\.org\/(?:raw|image)/i);
  assert.match(completed, /External map/);
  assert.match(completed, /href="https:\/\/example\.org\/forecast" target="_blank" rel="noopener noreferrer"/);
  assert.match(completed, /Unsafe script App route/);
  assert.match(completed, /Response truncated\./);
  assert.match(render("delta", { text: "<strong>Text</strong>" }), /&lt;strong&gt;Text&lt;\/strong&gt;/);
});
