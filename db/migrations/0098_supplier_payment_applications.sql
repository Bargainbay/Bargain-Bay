-- Which bank payment paid which supplier invoice or consigned unit.
CREATE TABLE IF NOT EXISTS supplier_payment_applications (
  id                  serial PRIMARY KEY,
  expense_id          integer NOT NULL,
  purchase_invoice_id integer,
  consignment_sku     text,
  amount              numeric(10,2) NOT NULL CHECK (amount > 0),
  created_by          text,
  created_at          timestamptz DEFAULT now(),
  CHECK ((purchase_invoice_id IS NULL) <> (consignment_sku IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_spa_expense ON supplier_payment_applications(expense_id);
CREATE INDEX IF NOT EXISTS idx_spa_invoice ON supplier_payment_applications(purchase_invoice_id);
CREATE INDEX IF NOT EXISTS idx_spa_unit ON supplier_payment_applications(consignment_sku);
