-- AlterTable
ALTER TABLE `ServiceToken` ADD COLUMN `createdById` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `UserKeys` ADD COLUMN `keyExposedAt` DATETIME(3) NULL;
