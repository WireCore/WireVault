-- AlterTable
ALTER TABLE `User` ADD COLUMN `serviceOrgId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `ServiceToken` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(8) NOT NULL,
    `tokenHash` BINARY(32) NOT NULL,
    `expiresAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ServiceToken_tokenHash_key`(`tokenHash`),
    INDEX `ServiceToken_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `User_serviceOrgId_key` ON `User`(`serviceOrgId`);

-- AddForeignKey
ALTER TABLE `User` ADD CONSTRAINT `User_serviceOrgId_fkey` FOREIGN KEY (`serviceOrgId`) REFERENCES `Organization`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ServiceToken` ADD CONSTRAINT `ServiceToken_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

