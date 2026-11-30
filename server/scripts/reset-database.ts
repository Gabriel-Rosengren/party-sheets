/**
 * Gives a test run a brand-new database: drops it, creates it again and applies the
 * migrations. Used by the integration tests (vitest global setup) and the e2e API.
 *
 * Only databases named `*_test` or `*_e2e` can be reset, so this can never wipe the dev
 * database, whatever URL it is given.
 *
 *   DATABASE_URL=postgresql://.../party_sheets_e2e node --import tsx scripts/reset-database.ts
 */
import { execSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';

const SERVER_DIR = fileURLToPath(new URL('..', import.meta.url));
const THROWAWAY_NAME = /^[a-z0-9_]+_(test|e2e)$/;

export async function resetDatabase(url: string): Promise<void> {
  const name = new URL(url).pathname.slice(1);
  if (!THROWAWAY_NAME.test(name)) {
    throw new Error(`Refusing to reset "${name}": only *_test and *_e2e databases are throwaway.`);
  }

  // A database can't drop itself, so connect to the server's built-in `postgres` database.
  const maintenanceUrl = new URL(url);
  maintenanceUrl.pathname = '/postgres';
  const client = new pg.Client({ connectionString: maintenanceUrl.toString() });
  try {
    await client.connect();
  } catch (cause) {
    const hint = `Can't reach Postgres at ${maintenanceUrl.host}. Is it running? Try \`npm run db:up\`.`;
    throw new Error(hint, { cause });
  }
  try {
    // FORCE closes connections a previous, interrupted run may have left open.
    await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await client.query(`CREATE DATABASE "${name}"`);
  } finally {
    await client.end();
  }

  execSync('npx prisma migrate deploy', {
    cwd: SERVER_DIR,
    stdio: 'pipe',
    env: { ...process.env, DATABASE_URL: url },
  });
}

const runAsScript = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (runAsScript) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL to the database to reset.');
  await resetDatabase(url);
}
