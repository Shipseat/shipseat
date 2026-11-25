---
name: db-safe-access
description: Ask a human to run read-only database queries for you, by writing a checks file and reading the results file. Use when you need facts that only the live database has (counts, whether a column or table exists, a few sample rows).
---

# Getting production facts without database access

You never get database credentials. You never connect to the database. You never run the `run-checks` command yourself. A human runs it, and you read what it wrote.

## Protocol

1. Decide the smallest set of questions you need answered. Prefer counts and aggregates over raw rows. Do not select personal data (names, emails, phone numbers, addresses, anything health or payment related) unless the task truly needs it, and say so in `purpose`.
2. Write `checks/<name>.json`:

   ```json
   {
     "name": "order-backlog",
     "purpose": "Why you need these answers, in one sentence a reviewer can judge.",
     "queries": [
       { "id": "open-orders", "sql": "SELECT count(*) FROM orders WHERE status = 'open'" },
       { "id": "sample", "sql": "SELECT id, status FROM orders", "maxRows": 5 }
     ]
   }
   ```

   - `name` and every `id`: letters, digits, `.`, `_`, `-`. Ids are unique.
   - One statement per query, starting with `SELECT` (or `WITH ... SELECT`). No writes, no `INTO`, no `EXEC`, no locking hints, no second statement.
   - `maxRows` is optional and can only lower the configured row cap.
3. Tell the human to review the file and run exactly one line:

   ```
   shipseat run db-safe-access run-checks -- checks/order-backlog.json
   ```

   Do not run it yourself, even if you can.
4. Wait. When the human says it ran, read `results/<name>.<timestamp>.json` (the newest one for your name). Each result has `ok`, `columns`, `rows`, `rowCount`, `truncated`, `durationMs`, or `error`.

## If something goes wrong

- The whole file is refused before anything runs if any query breaks a rule, or the file is malformed. The human sees which query and which rule. Fix that query and ask again.
- `truncated: true` means there were more rows than the cap. Ask a narrower question (aggregate, filter, lower limit) instead of asking for the cap to be raised.
- A kill switch can stop all queries at any time. If the human says it is on, stop asking and wait.
- A result with `ok: false` failed on its own (timeout, engine error). Other results in the same file are still valid.

## Rules for you

- Never put credentials, tokens or connection strings in a checks file, in a message, or anywhere else.
- Never try to get around a refusal by rewording a query to hide a keyword. The rules protect a live system; ask the human instead.
- Keep results out of public places: the rows came from a real database.
