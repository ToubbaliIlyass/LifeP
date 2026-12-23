/**
 * Encrypts what is already stored (or decrypts it all again). A dry run unless
 * told otherwise. Read docs/encryption.md before running it on real data.
 *
 *   npx tsx scripts/encrypt-data.ts                              what there is to do
 *   npx tsx scripts/encrypt-data.ts --apply --backup <file>      encrypt
 *   npx tsx scripts/encrypt-data.ts --decrypt [--apply --backup <file>]
 *   npx tsx scripts/encrypt-data.ts --rewrap  [--apply --backup <file>]   after changing the master key
 *
 * Takes from the environment what the app takes: TURSO_DATABASE_URL,
 * TURSO_AUTH_TOKEN, ACTURE_MASTER_KEY (and _PREVIOUS), ACTURE_ENCRYPT_WRITES,
 * set here as they are in the app. No .env file is read. Prints counts, never content.
 */
import { createClient } from '@libsql/client'
import { parseArgs } from 'node:util'
import { masterKeys, writesEncrypted } from '@/lib/crypt'
import { verifyFresh } from '@/lib/db/backup'

async function main() {
  const { values: a } = parseArgs({ options: {
    apply: { type: 'boolean' }, decrypt: { type: 'boolean' }, rewrap: { type: 'boolean' }, backup: { type: 'string' },
    // Only for a database the app has never written encrypted to.
    'first-key': { type: 'boolean' },
  } })
  const url = process.env.TURSO_DATABASE_URL
  if (!url) throw new Error('Set TURSO_DATABASE_URL (for the local database: file:./data/lifep.db).')
  const { current } = masterKeys()
  if (!current) throw new Error('Set ACTURE_MASTER_KEY, the same one the app has.')
  // Imported once the address is known: it connects as it loads.
  const { checkKeys, convert, rewrap, survey } = await import('@/lib/db/convert')
  const client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN || undefined })
  console.log(`Database: ${url.split('?')[0]}`)
  console.log(`Master key id: ${current.id}`)
  const keys = await checkKeys(client)
  console.log('Data keys, by the master key that wraps them:', keys)

  const mode = a.decrypt ? 'decrypt' as const : 'encrypt' as const
  if (!a.rewrap) console.log(`Still to ${mode}:`, await survey(client, mode))
  if (!a.apply) return console.log('Dry run: nothing was written. Add --apply --backup <file>.')

  if (!a.backup) throw new Error('--apply needs --backup <file>: take one with scripts/backup-data.ts.')
  verifyFresh(a.backup, url)

  if (a.rewrap) {
    console.log(`Data keys wrapped again: ${await rewrap(client)}`)
    return console.log('Data keys now:', await checkKeys(client))
  }
  if (mode === 'encrypt') {
    if (!writesEncrypted()) throw new Error('Turn ACTURE_ENCRYPT_WRITES=1 on in the app first, then set it here too.')
    // With no data key yet, nothing proves this is the app's master key; a wrong one would lock the app out of its data.
    if (!Object.keys(keys).length && !a['first-key']) {
      throw new Error('The app has not written anything encrypted yet. Change something in the app (with ACTURE_ENCRYPT_WRITES=1), then run this again.')
    }
  } else if (writesEncrypted()) {
    throw new Error('Turn ACTURE_ENCRYPT_WRITES off in the app first (and unset it here), then decrypt.')
  }
  console.log('Converted:', await convert(client, mode))
  const left = await survey(client, mode)
  console.log('Left:', left)
  if (Object.values(left).some((c) => c.values)) throw new Error('Some are left (written while this ran?). Run it again.')
  console.log('Done: every value was read back and opens.')
}

main().catch((e) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(1) })
