-- CreateTable
CREATE TABLE `Vault` (
    `id` CHAR(36) NOT NULL,
    `ownerUserId` VARCHAR(191) NULL,
    `name` TEXT NOT NULL,
    `keyVersion` INTEGER NOT NULL DEFAULT 1,
    `travelSafe` BOOLEAN NOT NULL DEFAULT false,
    `approvalRequired` BOOLEAN NOT NULL DEFAULT false,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Vault_ownerUserId_idx`(`ownerUserId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `VaultGrant` (
    `id` VARCHAR(191) NOT NULL,
    `vaultId` CHAR(36) NOT NULL,
    `granteeType` VARCHAR(16) NOT NULL,
    `granteeId` VARCHAR(191) NOT NULL,
    `role` VARCHAR(16) NOT NULL,
    `keyVersion` INTEGER NOT NULL,
    `envelope` TEXT NOT NULL,
    `state` VARCHAR(16) NOT NULL DEFAULT 'active',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `VaultGrant_granteeType_granteeId_idx`(`granteeType`, `granteeId`),
    UNIQUE INDEX `VaultGrant_vaultId_granteeType_granteeId_keyVersion_key`(`vaultId`, `granteeType`, `granteeId`, `keyVersion`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Item` (
    `id` CHAR(36) NOT NULL,
    `vaultId` CHAR(36) NOT NULL,
    `itemKey` TEXT NULL,
    `itemKeyVersion` INTEGER NOT NULL DEFAULT 1,
    `vaultKeyVersion` INTEGER NOT NULL,
    `schemaVersion` INTEGER NOT NULL,
    `data` MEDIUMTEXT NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `deletedAt` DATETIME(3) NULL,
    `purgedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Item_vaultId_idx`(`vaultId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ItemHistory` (
    `id` VARCHAR(191) NOT NULL,
    `itemId` CHAR(36) NOT NULL,
    `revision` INTEGER NOT NULL,
    `itemKeyVersion` INTEGER NOT NULL,
    `schemaVersion` INTEGER NOT NULL,
    `data` MEDIUMTEXT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ItemHistory_itemId_revision_key`(`itemId`, `revision`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Folder` (
    `id` CHAR(36) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `parentId` CHAR(36) NULL,
    `name` TEXT NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `deletedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Folder_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ItemUserMeta` (
    `userId` VARCHAR(191) NOT NULL,
    `itemId` CHAR(36) NOT NULL,
    `data` TEXT NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`userId`, `itemId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Vault` ADD CONSTRAINT `Vault_ownerUserId_fkey` FOREIGN KEY (`ownerUserId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `VaultGrant` ADD CONSTRAINT `VaultGrant_vaultId_fkey` FOREIGN KEY (`vaultId`) REFERENCES `Vault`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Item` ADD CONSTRAINT `Item_vaultId_fkey` FOREIGN KEY (`vaultId`) REFERENCES `Vault`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ItemHistory` ADD CONSTRAINT `ItemHistory_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `Item`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Folder` ADD CONSTRAINT `Folder_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ItemUserMeta` ADD CONSTRAINT `ItemUserMeta_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ItemUserMeta` ADD CONSTRAINT `ItemUserMeta_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `Item`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
