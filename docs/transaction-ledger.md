# SQLite transaction log

The SQLite Transaction Log records a date, signed amount, currency, and description for each transaction. A category and receipt or statement reference are optional. The SQLite Ledger Reader lists approved entries and can filter by date.

1. Open **Tools → Data → SQLite Transaction Log → Set up**. Give the ledger a name such as `household`.
2. Attach the saved tool to the agent that records transactions.
3. Ask the agent to log an entry. For example, “Log a USD 24.50 grocery expense on November 29, 2026 in the household ledger.”
4. Check the date, amount, and other details in **Chat**, **Inbox**, or the run. Approving adds the entry to the ledger.
5. To look up transactions, set up **SQLite Ledger Reader** with the same ledger name and attach it to the agent that answers those questions.

Entries live in the owner’s ledger in `lab-agents.sqlite` on the app’s data volume. The tool stores amounts as signed integers in the currency’s minor unit. Spending uses a negative value and incoming money uses a positive value. The reader returns entries in the order they were recorded, newest first, and supports inclusive date filters and paging.

The writer appends one approved entry per call. Agent archive exports contain the agent’s saved files and history. The ledger itself belongs to the app’s data volume.
