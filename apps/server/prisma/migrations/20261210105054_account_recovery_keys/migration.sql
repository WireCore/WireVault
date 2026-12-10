-- AlterTable
ALTER TABLE `UserKeys` ADD COLUMN `dataKeyWrap` TEXT NULL;

-- CreateTable
CREATE TABLE `InactiveUserKey` (
    `userId` VARCHAR(191) NOT NULL,
    `keyId` INTEGER NOT NULL,
    `state` VARCHAR(16) NOT NULL,
    `publicKey` BINARY(32) NOT NULL,
    `dataKeyWrap` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`userId`, `keyId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `RecoveryRequest` (
    `id` VARCHAR(191) NOT NULL,
    `orgId` VARCHAR(191) NOT NULL,
    `memberId` VARCHAR(191) NOT NULL,
    `userKeyId` INTEGER NOT NULL,
    `membershipKeyId` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `RecoveryRequest_memberId_idx`(`memberId`),
    UNIQUE INDEX `RecoveryRequest_orgId_memberId_key`(`orgId`, `memberId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `InactiveUserKey` ADD CONSTRAINT `InactiveUserKey_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RecoveryRequest` ADD CONSTRAINT `RecoveryRequest_orgId_fkey` FOREIGN KEY (`orgId`) REFERENCES `Organization`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RecoveryRequest` ADD CONSTRAINT `RecoveryRequest_memberId_fkey` FOREIGN KEY (`memberId`) REFERENCES `Member`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
