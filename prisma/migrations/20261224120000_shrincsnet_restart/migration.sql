-- SHRINCSNET restarted on 2026-12-23 from a new genesis block: everything synced from the previous chain is gone.
-- What the new chain has is synced again.
DELETE FROM "AddressState" WHERE "chain" = 'shrincs';
DELETE FROM "Utxo" WHERE "chain" = 'shrincs';
DELETE FROM "Tx" WHERE "chain" = 'shrincs';
DELETE FROM "RawTx" WHERE "chain" = 'shrincs';
DELETE FROM "Header" WHERE "chain" = 'shrincs';
