# Encryption of stored content

Acture's server encrypts what you write before it is saved to the database. This is **not end-to-end encryption**: the server holds the keys and reads the content to run the app.

## How it works

- AES-256-GCM (`node:crypto`), a new random 96-bit nonce per value, full 128-bit tag.
- Each user has a random 256-bit **data key**. It is stored in the database only wrapped (encrypted) by the **master key**, in a hidden `nodes` row of type `DataKey`. No migration is needed.
- The **master key** is an environment variable on the server, never in the database or the repository.
- Each value is bound to its user, table and field name, and to its row when the row id is known at the time of writing (updates, restores, conversion). A value moved elsewhere does not open. A value written by an insert is not bound to a row, so someone who can edit the database could swap it between rows of the same user and field without being noticed.
- A stored value looks like `\u0001e1.<master key id>.<r|n>.<nonce>.<ciphertext+tag>`. The key id is the master key in use when it was written; after a rotation it is out of date and nothing relies on it.
- Code: `src/lib/crypt.ts` (cryptography), `src/lib/db/sealed.ts` (what is encrypted, data keys), `src/lib/db/convert.ts`, `backup.ts`. All table access goes through `src/lib/graph/queries.ts` and `src/lib/db/`; `one-place.test.ts` fails if a file goes around them.

## What is protected

Someone who gets a copy of the database (a leak, a stolen backup, a database token) without the master key cannot read: every value inside node and edge `properties` (titles, notes, dates, checklists, settings, memories, chat proposals' contents, outbox receipts including deleted items, waiting reminder texts, token names, push keys), proposal summaries, operations, rejection reasons and results, custom type schemas, and users' names and emails. A field added later is encrypted by default.

## What is not protected

- **Readable in the database:** ids, counts, timestamps; node types (including custom type names), edge types, proposal status; property *names*; the approximate length of each value; `archivedAt` and `archiveKeep`; the outbox's change id and device-made id (`SyncOp.op`, `local`); the SHA-256 of each AI token; each device's push service address; the day the last morning summary was sent; the sign-in provider's user id.
- **The server.** Anyone who controls the running server, its environment variables or the Vercel account can read everything.
- **AI provider.** Text sent to Tuck, capture, transcription or a connected AI client reaches that provider readable.
- **The device.** Changes waiting to be sent and drafts are kept in the browser's storage as plain text.
- **Sign-in provider.** Supabase holds your name and email.
- **Exports** (Settings, Data) are plain JSON.
- **Older copies.** Free pages of the database file until it is rebuilt (step 4 below). Backups and the database host's point-in-time history made before conversion stay readable until they expire.
- Someone who can *write* to the database can delete or swap rows as above, and roll a value back to an earlier one.

## Environment variables

| Variable | Meaning |
|---|---|
| `ACTURE_MASTER_KEY` | 32 bytes, base64. Without it: plain text as before, and a refusal if encrypted data exists. |
| `ACTURE_ENCRYPT_WRITES` | `1`: new writes are encrypted. Unset or `0`: plain (encrypted values are still read). |
| `ACTURE_MASTER_KEY_PREVIOUS` | Only while rotating. |

## The key

Make it with `openssl rand -base64 32`. **If it is lost, everything encrypted is lost.** Keep it in two places that do not depend on each other (a password manager and a printed or offline copy), never in the repository, a chat or an email. In Vercel add it as a *Sensitive* variable.

## Failure behaviour

A wrong or missing key, or a damaged value, makes the request fail with a server error and an `[encryption] …` line in the server log. Nothing is shown as empty, shown as ciphertext or written over. Changes made on a device meanwhile wait there and are sent once the server works again. A running process keeps data keys it has already opened; restart it after changing keys.

## Rollout

Each step is a separate deployment. Do not start the next until the app has been used on the current one.

**Before anything:** check which environments use the production database (Preview deployments, a local `.env.local`). Every one of them must get the same key and be on this code, or stop using that database.

1. **Stage a: read both, write plain.** Make the key, store it safely, add `ACTURE_MASTER_KEY` in Vercel, *then* deploy this code. (Set the key first so that every deployment of this code has it: a Vercel rollback keeps the old deployment's environment variables.)
   *Undo:* nothing is encrypted, so remove the variable or roll back to any build.
2. **Stage b: write encrypted.** Set `ACTURE_ENCRYPT_WRITES=1` and redeploy. Add and edit a to-do and reload.
   *Undo:* unset it and redeploy. What was written encrypted stays encrypted and is still read. **From now on never roll back to a build older than stage a**: it would show ciphertext as titles and could save over it. To go that far back, decrypt first (below).
3. **Stage c: convert what is already there.** From this repository on your computer:

```sh
read -rs ACTURE_MASTER_KEY; export ACTURE_MASTER_KEY     # paste; it is not echoed or kept in history
read -rs TURSO_AUTH_TOKEN; export TURSO_AUTH_TOKEN
export TURSO_DATABASE_URL=libsql://…
export ACTURE_ENCRYPT_WRITES=1

npx tsx scripts/backup-data.ts                            # prints the file, in ~/acture-backups
npx tsx scripts/encrypt-data.ts                           # dry run: counts only
npx tsx scripts/encrypt-data.ts --apply --backup <file>   # the backup must be under an hour old
```

   Rehearse first: restore the backup into a new, empty database (`TURSO_DATABASE_URL=<new> npx tsx scripts/backup-data.ts --restore <file> --yes`) and convert that. The app can stay in use while converting. It can be stopped (Ctrl-C) and run again. It does not change `updated_at`. It refuses if the app has not written anything encrypted yet, because nothing would prove the key is the app's.

   *Undo:* decrypt everything back, below.

4. **Clear the leftover pages.** Overwriting a row does not erase its old bytes: after converting, the database file still holds pieces of the old plain text until it is rebuilt. Run `VACUUM` (then `PRAGMA wal_checkpoint(TRUNCATE)`) on the database. If the host does not allow that, take a new backup and restore it into a new database, point the app at it, and delete the old one once you are sure.

The backup holds **plain text** for whatever was not yet encrypted. Once you are satisfied, delete it or keep it somewhere encrypted.

## Decrypting everything (full rollback)

1. Unset `ACTURE_ENCRYPT_WRITES` in Vercel and redeploy. Keep the key.
2. With the same shell variables, `ACTURE_ENCRYPT_WRITES` unset:

```sh
npx tsx scripts/backup-data.ts
npx tsx scripts/encrypt-data.ts --decrypt
npx tsx scripts/encrypt-data.ts --decrypt --apply --backup <file>
```

3. Run the dry run again: every count must be 0. Only then may the key be removed or an older build deployed.

A build older than stage a does not know the `DataKey` rows: they would show in its export, could reach its AI context, and Start over would delete them. That is harmless once everything is decrypted, or delete them first (`delete from nodes where type = 'DataKey'`, only when every count is 0).

The `DataKey` rows stay. To turn encryption on again, use the same master key (with a different one, encrypted writes fail until those rows are deleted).

## Rotating the master key

1. Make a new key and store it. In Vercel set `ACTURE_MASTER_KEY` to the new one and `ACTURE_MASTER_KEY_PREVIOUS` to the old one; redeploy.
2. Once that deployment is live, with both variables set locally: `npx tsx scripts/backup-data.ts`, then `npx tsx scripts/encrypt-data.ts --rewrap` (dry run) and `--rewrap --apply --backup <file>`.
3. Remove `ACTURE_MASTER_KEY_PREVIOUS` and redeploy. Keep the old key for as long as any backup or database history made before step 2 exists.

After step 2, a Vercel rollback to a deployment made before step 1 has only the old key and will refuse to run.

This re-wraps the data keys; the values do not change. It therefore does **not** help if someone has had both the old master key and a copy of the database: they could have opened the data keys, which stay the same.

## Restoring a backup

From the project folder, `npx tsx scripts/backup-data.ts --restore <file> --yes` into a new, empty database (its tables are made for you), then point the app at it. It refuses a database that has rows. A backup taken after encryption needs the master key that was current then.

## For developers

- Never move, rename or compute on stored values in SQL: they are bound to user, table and field name, and SQL sees ciphertext. A data migration has to run in code, through the query modules.
- A new field is encrypted without doing anything. To let SQL read one, add it to `PLAIN_FIELDS` with the reason; data already stored under it stays encrypted.
- Run the suite with encryption on too: `ACTURE_MASTER_KEY=$(openssl rand -base64 32) ACTURE_ENCRYPT_WRITES=1 npm test`.
