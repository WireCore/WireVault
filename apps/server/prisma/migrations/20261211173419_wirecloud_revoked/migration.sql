-- AlterTable
ALTER TABLE `Member` ADD COLUMN `revokedAt` DATETIME(3) NULL,
    ADD COLUMN `revokedTeams` JSON NULL;
