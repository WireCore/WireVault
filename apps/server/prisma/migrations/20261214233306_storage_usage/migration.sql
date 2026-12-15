-- CreateTable
CREATE TABLE `StorageUsage` (
    `kind` VARCHAR(16) NOT NULL,
    `ownerType` VARCHAR(8) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `bytes` BIGINT NOT NULL DEFAULT 0,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`kind`, `ownerType`, `ownerId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
