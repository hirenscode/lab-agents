import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { test } from "node:test";
import { assertToolMix, createToolRegistry } from "../src/tools/registry.mjs";
import { createWebSearch } from "../src/tools/web-search.mjs";

const tool = { id: 9, type: "web_search", permission: "read", name: "Web Search", scope: {} };
const apiKey = "fixture-search-key";
const row = { title: "Project release", url: "https://example.com/releases#notes", description: "New release    notes." };

function fixture({ status = 200, body = JSON.stringify({ type: "search", web: { results: [row] } }),
  headers = {}, afterRequest } = {}) {
  const requests = [];
  const domains = [];
  const webSearch = createWebSearch(apiKey, {
    async lookup(name) { domains.push(name); return [{ address: "93.184.216.34", family: 4 }]; },
    request(url, options, onResponse) {
      requests.push({ url, options });
      const outgoing = new EventEmitter();
      outgoing.end = () => {
        const response = Readable.from([Buffer.from(body)]);
        response.statusCode = status;
        response.headers = headers;
        onResponse(response);
        afterRequest?.();
      };
      return outgoing;
    },
  });
  return { registry: createToolRegistry({ webSearch }), requests, domains };
}

test("web search calls only Brave, passes its key separately, and returns source links and snippets", async () => {
  const replies = [row, { ...row, url: "https://example.com/releases#other" }, { url: "javascript:alert(1)" },
    { url: "http://127.0.0.1/private" }, { url: "https://user:pass@example.test/" },
    { title: "Second release", url: "https://example.org/second", description: "Another source" },
    { url: "https://example.org/third" }];
  const { registry, requests, domains } = fixture({ body: JSON.stringify({ type: "search", web: { results: replies } }) });
  const result = await registry.run(tool, { query: " release notes & site:example.com ", limit: 2, freshness: "week" });
  assert.deepEqual(result, { source: "web", provider: "Brave Search", results: [
    { title: "Project release", url: "https://example.com/releases", snippet: "New release notes." },
    { title: "Second release", url: "https://example.org/second", snippet: "Another source" },
  ] });
  const [{ url, options }] = requests;
  assert.equal(url.origin + url.pathname, "https://api.search.brave.com/res/v1/web/search");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    q: "release notes & site:example.com", count: "2", result_filter: "web", text_decorations: "false", freshness: "pw",
  });
  assert.deepEqual(domains, ["api.search.brave.com."]);
  assert.equal(options.headers["x-subscription-token"], apiKey);
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(registry.list().find(({ id }) => id === "web_search").setupHint, undefined);
  assert.ok(!JSON.stringify([registry.list(), registry.definition(tool), result]).includes(apiKey));
});

test("web search returns complete bounded JSON and handles no results", async () => {
  const results = Array.from({ length: 8 }, (_, index) => ({
    url: "https://example.com/" + index + "x".repeat(570),
    title: "\\".repeat(140), description: '"'.repeat(280),
  }));
  const { registry } = fixture({ body: JSON.stringify({ type: "search", web: { results } }) });
  const report = await registry.run(tool, { query: "query" });
  assert.ok(report.results.length > 0 && report.results.length < 5);
  assert.ok(JSON.stringify(report).length < 4000);
  const empty = fixture({ body: '{"type":"search"}' });
  assert.deepEqual((await empty.registry.run(tool, { query: "missing" })).results, []);
});

test("web search rejects invalid arguments and keeps unconfigured setups visible", async () => {
  const { registry, requests } = fixture();
  for (const args of [{ query: " " }, { query: "a ".repeat(76) }, { query: "one\u0000two" }]) {
    await assert.rejects(registry.run(tool, args), { code: "search_query" });
  }
  for (const args of [{ query: "abc", limit: 6 }, { query: "abc", url: "https://other.example/" }]) {
    await assert.rejects(registry.run(tool, args), { code: "invalid_tool" });
  }
  assert.equal(requests.length, 0);
  const offline = createToolRegistry();
  assert.match(offline.list().find(({ id }) => id === "web_search").setupHint, /BRAVE_SEARCH_API_KEY/);
  await assert.rejects(offline.run(tool, { query: "abc" }), { code: "search_unavailable", message: /BRAVE_SEARCH_API_KEY/ });
  assert.throws(() => assertToolMix([tool, { type: "file_writer", permission: "propose" }]), { code: "invalid_tool" });
});

test("web search denies redirects and reports provider failures without exposing the response or key", async () => {
  for (const [options, message] of [
    [{ status: 302, headers: { location: "http://api.search.brave.com/redirect" } }, /unavailable/],
    [{ status: 403, body: apiKey }, /rejected.*credentials/],
    [{ status: 429 }, /quota limit/],
    [{ body: "invalid JSON" }, /unavailable/],
    [{ body: "x".repeat(128 * 1024 + 1) }, /unavailable/],
  ]) {
    const { registry, requests } = fixture(options);
    await assert.rejects(registry.run(tool, { query: "abc" }), (error) =>
      error.code === "search_unavailable" && message.test(error.message) && !error.message.includes(apiKey));
    assert.equal(requests.length, 1);
  }
  const abort = new AbortController();
  const { registry } = fixture({ afterRequest: () => abort.abort(new Error("Search stopped")) });
  await assert.rejects(registry.run(tool, { query: "abc" }, {}, abort.signal), /Search stopped/);
});
