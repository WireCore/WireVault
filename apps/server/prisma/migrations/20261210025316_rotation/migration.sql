-- AlterTable
ALTER TABLE `Item` ADD COLUMN `editedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

-- AlterTable
ALTER TABLE `Vault` ADD COLUMN `rotatedAt` DATETIME(3) NULL,
    ADD COLUMN `rotatingTo` INTEGER NULL,
    ADD COLUMN `rotationBy` VARCHAR(191) NULL,
    ADD COLUMN `rotationHeartbeatAt` DATETIME(3) NULL;

-- Existing items were last edited when they were last updated.
UPDATE `Item` SET `editedAt` = `updatedAt`;
