// Starts the API for end-to-end tests on its own port and a throwaway database, so it can
// run next to `npm run dev` without touching the dev database.
import { execFileSync, spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'server');
const env = {
  ...process.env,
  // 'test' disables the login rate limiter; e2e registers many accounts quickly.
  NODE_ENV: 'test',
  PORT: process.env.E2E_API_PORT ?? '3101',
  // On the Postgres from docker-compose.yml (or CI's Postgres service).
  DATABASE_URL: 'postgresql://party:party@localhost:5432/party_sheets_e2e',
  JWT_SECRET: 'e2e-secret-that-is-definitely-longer-than-32-chars',
  CLIENT_ORIGIN: process.env.E2E_WEB_URL ?? 'http://localhost:5174',
};

execFileSync(process.execPath, ['--import', 'tsx', 'scripts/reset-database.ts'], {
  cwd: serverDir,
  env,
  stdio: 'inherit',
});

const api = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
  cwd: serverDir,
  env,
  stdio: 'inherit',
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => api.kill(signal));
api.on('exit', (code) => process.exit(code ?? 0));
