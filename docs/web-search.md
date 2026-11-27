# Web Search

Web Search gives an agent up to five links, titles, and excerpts from public web pages. It can filter results to the last day, week, month, or year. The run log credits Brave Search, and the tool asks the agent to cite the result links it uses.

1. Create a Brave Search API key in the provider dashboard. [Brave Search API authentication](https://api-dashboard.search.brave.com/documentation/guides/authentication)
2. Set `BRAVE_SEARCH_API_KEY` in the local `.env` used by Docker Compose, then recreate the Lab Agents container. For a direct Node deployment, set the variable in the server process environment. The key stays on the server.
3. Open **Tools → Web → Web Search** and save a setup. Attach it from the agent editor. Choose a separate agent if the current agent uses a file-changing tool.
4. Ask the agent a question that calls for a public search. For example, ask it to find the latest release notes for a public project and include the source links.

Lab Agents sends the search terms to Brave Search. Keep personal data and credentials out of search requests. Use **Web Fetch** with an allowed hostname when the agent needs to read a specific page.
