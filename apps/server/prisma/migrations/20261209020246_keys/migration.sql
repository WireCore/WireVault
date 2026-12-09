-- CreateTable
CREATE TABLE `UserKeys` (
    `userId` VARCHAR(191) NOT NULL,
    `keyId` INTEGER NOT NULL DEFAULT 1,
    `algorithm` VARCHAR(32) NOT NULL DEFAULT 'x25519',
    `publicKey` BINARY(32) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `UserKeyWrap` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `keyId` INTEGER NOT NULL,
    `type` VARCHAR(32) NOT NULL,
    `label` VARCHAR(16) NULL,
    `kdfSalt` BINARY(16) NOT NULL,
    `kdfParams` JSON NOT NULL,
    `envelope` TEXT NOT NULL,
    `state` VARCHAR(16) NOT NULL DEFAULT 'active',
    `usedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `UserKeyWrap_userId_type_idx`(`userId`, `type`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `UserKeys` ADD CONSTRAINT `UserKeys_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
