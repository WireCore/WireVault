-- DropForeignKey
ALTER TABLE `User` DROP FOREIGN KEY `User_serviceOrgId_fkey`;

-- DropIndex
DROP INDEX `User_serviceOrgId_key` ON `User`;

-- AlterTable
ALTER TABLE `DesktopConnectCode` ADD COLUMN `kind` VARCHAR(8) NOT NULL DEFAULT 'desktop';

-- AlterTable
ALTER TABLE `ServiceToken` ADD COLUMN `name` TEXT NULL,
    ADD COLUMN `revokedAt` DATETIME(3) NULL,
    ADD COLUMN `wrappedKey` TEXT NULL;

-- AlterTable
ALTER TABLE `User` ADD COLUMN `serviceKind` VARCHAR(16) NULL;

-- CreateIndex
CREATE INDEX `User_serviceOrgId_idx` ON `User`(`serviceOrgId`);

-- Backfill (by hand): every service account so far is its org's provisioner.
UPDATE `User` SET `serviceKind` = 'provisioner' WHERE `serviceOrgId` IS NOT NULL;

-- AddForeignKey (by hand: Prisma 7.10.1 emitted `RecoveryRequest_orgId_fkey`
-- here, which exists already, instead of restoring this one)
ALTER TABLE `User` ADD CONSTRAINT `User_serviceOrgId_fkey` FOREIGN KEY (`serviceOrgId`) REFERENCES `Organization`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
