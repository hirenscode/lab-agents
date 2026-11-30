# Agent-managed SQLite tables

Agents can store records in real tables inside Lab Agents' `lab-agents.sqlite`. Each table has its own schema. `securities` and `operating`, for example, can have different columns and constraints. Tables and tool setups belong to the signed-in owner.

1. In **Tools → Data**, add **SQLite Table Creator** to the agent that will design the table. Ask it to propose a table and review the exact schema in Chat or Inbox. Each table has an automatically assigned `__row_id`. Choose columns of type `TEXT`, `INTEGER`, or `REAL`. Columns can be required or unique, and a group of columns can be unique together. For exact decimal data, use a scaled integer or text column.
2. Set up **SQLite Log** for the resulting table and attach it to the agent that owns the logging task. The Log can read the table and propose an insert, update, or delete for one row at a time. Approve the preview to apply the change. If the current row differs from the preview, reject the stale request and have the agent propose again. Use **Task** mode to delegate writes.
3. Set up **SQLite Reader** on the same table for agents that answer questions. It supports column selection, filters, sorting, and pagination. It returns the column definitions so agents can see what they can query.
4. To remove a table, set up **SQLite Table Dropper** on that table. Review the name and row count before approving. A drop permanently deletes the table and its rows. Existing tool setups point to that specific table and can be edited to select another one.

For a direct read from a terminal, use a read-only SQLite connection with the name you approved. This example uses the local NAS simulation and assumes a managed table named `securities`.

```sh
sqlite3 -readonly -header -column data/nas-local/lab-agents.sqlite 'SELECT * FROM securities ORDER BY __row_id;'
```
