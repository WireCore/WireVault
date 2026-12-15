-- AlterTable
ALTER TABLE `Item` ADD COLUMN `keyStale` BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE `ItemGrant` (
    `id` VARCHAR(191) NOT NULL,
    `itemId` CHAR(36) NOT NULL,
    `granteeType` VARCHAR(8) NOT NULL,
    `granteeId` VARCHAR(191) NOT NULL,
    `granteeKeyId` INTEGER NOT NULL,
    `role` VARCHAR(8) NOT NULL,
    `keyVersion` INTEGER NOT NULL,
    `envelope` TEXT NOT NULL,
    `senderType` VARCHAR(8) NOT NULL,
    `senderKeyId` INTEGER NOT NULL,
    `createdBy` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ItemGrant_granteeType_granteeId_idx`(`granteeType`, `granteeId`),
    UNIQUE INDEX `ItemGrant_itemId_granteeType_granteeId_keyVersion_key`(`itemId`, `granteeType`, `granteeId`, `keyVersion`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ItemGrant` ADD CONSTRAINT `ItemGrant_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `Item`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
