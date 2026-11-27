import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { SafetyError } from "../errors.mjs";
import { createUrlGuard } from "../safety/url-guard.mjs";

const endpoint = "https://api.search.brave.com/res/v1/web/search";
const maxResults = 5;
const maxQueryLength = 600;
export const searchSetup = "Set BRAVE_SEARCH_API_KEY on the Lab Agents server to enable Web Search.";

export const searchArgsSchema = {
  type: "object",
  properties: {
    query: { type: "string", minLength: 1, maxLength: maxQueryLength, description: "Public web search terms. Leave out private data and credentials." },
    limit: { type: "integer", minimum: 1, maximum: maxResults, description: "Maximum number of results. Defaults to 5." },
    freshness: { type: "string", enum: ["day", "week", "month", "year"], description: "Optional age limit based on page dates." },
  },
  required: ["query"],
  additionalProperties: false,
};

const freshnessCodes = { day: "pd", week: "pw", month: "pm", year: "py" };

function unavailable(message = "Brave Search is unavailable right now.") {
  return new SafetyError("search_unavailable", message);
}

function plainText(value, length) {
  return typeof value === "string" ? value.replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, length) : "";
}

function resultUrl(value) {
  if (typeof value !== "string" || value.length > 600) return;
  const url = URL.parse(value);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password
      || !url.hostname.includes(".") || isIP(url.hostname)) return;
  url.hash = "";
  if (url.href.length <= 600) return url.href;
}

function searchResults(body, limit) {
  const data = JSON.parse(body.toString("utf8"));
  if (data?.type !== "search" || (data.web != null && !Array.isArray(data.web.results))) throw unavailable();
  const answer = { source: "web", provider: "Brave Search", results: [] };
  const seen = new Set();
  for (const value of data.web?.results ?? []) {
    const url = resultUrl(value?.url);
    if (!url || seen.has(url)) continue;
    const title = plainText(value.title, 140) || new URL(url).hostname;
    const item = { title, url, snippet: plainText(value.description, 280) };
    // Keep complete JSON within the run engine's tool output limit.
    if (JSON.stringify([...answer.results, item]).length > 3800) break;
    answer.results.push(item);
    seen.add(url);
    if (answer.results.length === limit) break;
  }
  return answer;
}

export function createWebSearch(apiKey, { lookup, request = httpsRequest } = {}) {
  if (!apiKey) return;
  const fetchAllowed = createUrlGuard({
    lookup, maxBytes: 128 * 1024, maxRedirects: 0,
    request(url, options, callback) {
      return request(url, { ...options, headers: {
        ...options.headers, accept: "application/json", "x-subscription-token": apiKey,
      } }, callback);
    },
  });

  return async function search({ query, limit = maxResults, freshness }, signal) {
    const terms = query.trim();
    if (!terms || terms.length > maxQueryLength || terms.split(/\s+/u).length > 75 || /\p{Cc}/u.test(terms)) {
      throw new SafetyError("search_query", "Enter a search query of up to 600 characters and 75 words.");
    }
    const url = new URL(endpoint);
    url.search = new URLSearchParams({
      q: terms, count: String(limit), result_filter: "web", text_decorations: "false",
      ...(freshness && { freshness: freshnessCodes[freshness] }),
    });
    let response;
    try {
      response = await fetchAllowed(url.href, { allowedDomains: [url.hostname], signal });
    } catch {
      signal.throwIfAborted();
      throw unavailable();
    }
    if ([401, 403].includes(response.statusCode)) throw unavailable("Brave Search rejected the server's API credentials.");
    if (response.statusCode === 429) throw unavailable("Brave Search reached its request or quota limit. Try again later.");
    if (response.statusCode !== 200) throw unavailable();
    try { return searchResults(response.body, limit); }
    catch { throw unavailable(); }
  };
}
