-- Challenges live two minutes; one open while the server is updated is
-- simply asked for again.
DELETE FROM `KeyChallenge`;

-- AlterTable
ALTER TABLE `KeyChallenge` ADD COLUMN `keyId` INTEGER NOT NULL;

-- Recovery requests arrive with phase 2c (not released yet): an open one is
-- sent again.
DELETE FROM `RecoveryRequest`;

-- AlterTable
ALTER TABLE `RecoveryRequest` ADD COLUMN `recoveryOrgKeyId` INTEGER NOT NULL;

-- AlterTable
ALTER TABLE `SessionKeyProof` ADD COLUMN `keyId` INTEGER NOT NULL DEFAULT 1;
