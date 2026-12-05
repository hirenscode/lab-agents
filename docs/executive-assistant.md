# Executive Assistant

Create the specialists once, then create an Executive Assistant to coordinate them. You can also open **Chat** directly with any saved agent. A chat message starts its own run and preserves the agent's saved task and schedule. Chat history is saved. Recent completed turns can provide context for follow-up questions.

## Scheduled follow-ups

Tool-capable agents can schedule their own tasks during a chat, a normal run, or a delegated task. They can queue multiple distinct tasks and schedule more work from a follow-up. The default delay is three minutes, and a task can be scheduled for up to a week later.

Open **Task queue** from Chat or the agent editor to see upcoming work and cancel it. For tasks the chat agent scheduled, Chat also shows the scheduled time and the eventual result under the original reply.

The queue survives restarts and runs due tasks one at a time per agent. Each agent can have up to 12 pending tasks, and each run and its follow-ups can schedule up to 12 tasks in total. Scheduled actions use the agent's configured permissions and approval rules. A delegated question keeps its read-only scope.

## Set up the team

1. Create **MarketWatcher**. Use a description such as “Looks up U.S. market closes and calculates unrealized profit or loss for the positions in my portfolio.” Enable **Agent Aware** and allow questions.
2. Create **RealEstateWatcher**. Name its geography in the description and say which housing indicators it tracks. Enable **Agent Aware** and allow questions.
3. Create **Executive Assistant** with a saved task such as “Coordinate my specialists, ask for missing details, and give me a concise answer with the data date and source.” In **Team**, select the two specialists and save.
4. Open **Chat** and send “What was today's NVDA close and what is our unrealized profit or loss?” Chat starts with your Executive Assistant when a single agent has that name or description. A single agent labeled **Assistant** also works when there is no Executive Assistant. Use the **Agent** menu to switch conversations. Chat links to the specialist's run, whose **Conversation** card shows the delegation and reply. Delegated task replies carry code-computed outcomes and effect receipts back to the sender; Chat shows receipt chips for applied changes and a warning strip whenever an action request finished with no changes applied or only partial changes.

## MarketWatcher

- **DateTime** supplies the date in the exchange's time zone. For “today's close,” resolve the date in America/New_York and request that exact date. Report when the close is unavailable and give the most recent available date. Actual exchange schedules can include holidays and early closes. [NYSE trading calendar](https://www.nyse.com/trade/hours-calendars)
- **Portfolio P/L** reads two CSV files from one scoped NAS folder. It calculates the market value and unrealized USD profit or loss for matching long positions. Each holdings row holds a lot's total USD cost basis. Use the same date for the close and holdings snapshot. Prepare corporate-action-adjusted holdings and prices on a consistent per-share basis. The calculation excludes realized gains, dividends, fees that are outside the supplied cost basis, and currency conversions.
- A scheduled daily spreadsheet update needs a market-data feed, a broker or holdings export, and a spreadsheet connector with write access scoped to the target workbook and range. The Portfolio P/L tool works from local exports today. Live ingestion and workbook updates require connecting the chosen systems. [Example market data documentation](https://docs.alpaca.markets/us/reference/stockv3bars)

Use these columns in the read-only tool share. These rows contain sample values.

```csv
symbol,date,close_usd
NVDA,2026-11-25,120.50
```

```csv
symbol,as_of,shares,cost_basis_usd
NVDA,2026-11-25,10,1000.00
```

Save the files as `closes.csv` and `holdings.csv`. Each import is limited to 256 KiB. In **Tools**, configure **Portfolio P/L** to read their folder and attach it to MarketWatcher.

## RealEstateWatcher

- Use a housing source that covers the chosen ZIP, city, county, or metro. Track the data period, median sale price, new and active listings, days on market, and year-over-year changes. Use the same geography, property type, and reporting window for comparisons. [Redfin Data Center](https://www.redfin.com/news/data-center/housing-market/), [Redfin methodology](https://www.redfin.com/news/data-center/methodology/)
- Start with **File Reader** on a scoped share containing a small dated summary export, and give the agent the filename. For a source that exposes a readable public endpoint, **Web Fetch** can use an explicitly allowed hostname. For individual listing alerts, connect an authorized MLS or listing provider. Use a weekly schedule where it matches the source's reporting cadence.
