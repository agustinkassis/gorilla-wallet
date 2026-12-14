-- SHRINCSNET P2MR accounts: their SHRINCS (and P-521) public keys and the SHRINCS stateful counter.
ALTER TABLE "WalletAccount" ADD COLUMN "p2mr" TEXT;
ALTER TABLE "WalletAccount" ADD COLUMN "shrincsUsed" INTEGER NOT NULL DEFAULT 0;
