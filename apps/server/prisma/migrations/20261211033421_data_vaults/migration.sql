/*
  Warnings:

  - A unique constraint covering the columns `[dataFor]` on the table `Vault` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE `OrgKey` ADD COLUMN `exportAllowed` BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE `Vault` ADD COLUMN `dataFor` VARCHAR(64) NULL;

-- CreateTable
CREATE TABLE `ItemOrgMeta` (
    `itemId` CHAR(36) NOT NULL,
    `data` TEXT NOT NULL,
    `itemKeyVersion` INTEGER NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`itemId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `Vault_dataFor_key` ON `Vault`(`dataFor`);

-- AddForeignKey
ALTER TABLE `ItemOrgMeta` ADD CONSTRAINT `ItemOrgMeta_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `Item`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
