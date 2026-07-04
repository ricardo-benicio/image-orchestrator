import { readdir, readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pool } from './client.js'

const dir = join(dirname(fileURLToPath(import.meta.url)), 'migrations')

const files = (await readdir(dir)).sort()
for (const file of files) {
  const sql = await readFile(join(dir, file), 'utf8')
  await pool.query(sql)
  console.log(`Migration applied: ${file}`)
}

await pool.end()
