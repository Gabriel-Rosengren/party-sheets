import { resetDatabase } from '../scripts/reset-database';
import { TEST_DATABASE_URL } from './database-url';

/** Starts every run from a brand-new throwaway database. Never touches the dev database. */
export default async function setup() {
  await resetDatabase(TEST_DATABASE_URL);
}
