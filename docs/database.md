# The database

One table per kind of thing. It replaced a general graph (`nodes` and `edges`) that everything used to be kept in.

| Table | Holds |
|---|---|
| `users` | Accounts |
| `items` | Every id ever given out, its owner and its kind |
| `lists` | Areas and projects; `area_id` is the area a project is in |
| `todos` | To-dos, prayers included; `list_id` is the project or area it is in |
| `events` | Events; `list_id` as above |
| `time_blocks` | Places on the clock; `todo_id` is the to-do it is for, or null |
| `memories` | Facts the assistant was told about the user |
| `availability_rules` | Rules about their week ("I work 9 to 5") |
| `activity_signals` | What they were seen to do, and when: what the planner learns from |
| `user_settings`, `ai_usage` | One row each per user |
| `push_devices`, `api_tokens`, `sync_ops` | Devices, AI client tokens, answers given to the outbox |
| `data_keys` | Each user's encryption key, itself encrypted (docs/encryption.md) |
| `proposals` | What the assistant suggested |

## Rules

- **An id names one thing across all tables.** Undo, the outbox, proposals and the assistant all use bare ids. A row's `id` comes from `items`; deleting the `items` row deletes the thing.
- **A thing sits in one place.** Putting it somewhere else moves it. Deleting a list leaves what was in it, in no list.
- **Content columns hold JSON text**, encrypted when encryption is on, so dates and titles cannot be filtered or sorted on in SQL. Ids, links, kinds, times of writing and the fields in `PLAIN_FIELDS` (`src/lib/db/tables.ts`) can.
- **A field with no column goes in `extra`.** To give it one: add the column in `schema.ts` keyed by the field's name, and move what is stored in code, not SQL (it is encrypted for its place).
- **Only `src/lib/graph/queries.ts` and `src/lib/db/` touch tables** (`one-place.test.ts`). The app gets every kind in one shape, a `Node` with a `type` and `properties`, and what sits in what as an `Edge`. The assistant's tools and saved proposals speak that too.

## Moving a database that still has `nodes` and `edges`

`scripts/move-to-tables.ts` works on a private copy, compares old and new there with the app's own code, and only then writes the new tables, all at once or not at all. It leaves the old ones as they are. It stops, having written nothing, if anything has no place, if old and new differ, or if the database changed while it ran.

Between deploying and moving, the app shows errors, not empty lists. Changes made on a device wait there and are sent after. The assistant and connected AI clients do not work in that time. **Never run `drizzle-kit migrate` on the live database**: it has no record of the earlier migrations and would start from the first.

First, check which other deployments use the live database (Vercel previews, a local `.env.local`). Older builds keep writing to the old tables, and what they write after the move is lost.

In this folder, with the live values, and `ACTURE_MASTER_KEY` the one in Vercel:

```sh
read -rs ACTURE_MASTER_KEY; export ACTURE_MASTER_KEY     # paste; not echoed or kept in history
read -rs TURSO_AUTH_TOKEN; export TURSO_AUTH_TOKEN
export TURSO_DATABASE_URL=libsql://…

npx tsx scripts/move-to-tables.ts                        # 1. dry run, days ahead if you like: writes nothing
                                                         # 2. deploy this build
npx tsx scripts/backup-data.ts                           # 3. prints the file, in ~/acture-backups
npx tsx scripts/move-to-tables.ts --apply --backup <file>  # 4. the move
```

Then open the app: lists, today, an event, and ask Tuck something.

**A local database** (`data/test.db`, `data/lifep.db`) needs the same, once, after switching to this code; it is not encrypted, so no key:

```sh
export TURSO_DATABASE_URL=file:./data/test.db
npx tsx scripts/backup-data.ts
npx tsx scripts/move-to-tables.ts --apply --backup <file>
```

**Going back:** redeploy the build from before. The old tables are as they were at the move, so what was done since is not in them.

**Encryption tools** (`encrypt-data.ts`) work on the new tables only, from then on. Do not rotate the master key until the old tables are dropped: their copy of the data keys would still need the old one, and so would going back.

**After two weeks**, take a backup and drop `nodes`, `edges` and `node_types`, with their definitions in `schema.ts`. Until then they hold a second copy of everything from before the move, also of what is deleted later; "Start over" does not clear them.
