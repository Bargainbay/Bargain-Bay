// Which month a paid bill is FOR, kept apart from the expense row so a bank re-sync cannot undo it.
// Same statement as db/migrations/0091_expense_for_month.sql.
import { query } from './db';

const DDL = `
CREATE TABLE IF NOT EXISTS expense_for_month (
  expense_id integer PRIMARY KEY, for_month date NOT NULL, set_by text, set_at timestamptz NOT NULL DEFAULT now());`;
let ready = false;
export async function ensureForMonthSchema() { if (ready) return; await query(DDL); ready = true; }
