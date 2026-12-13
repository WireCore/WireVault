-- CreateTable
CREATE TABLE `DesktopConnectCode` (
    `id` VARCHAR(191) NOT NULL,
    `codeHash` BINARY(32) NOT NULL,
    `challenge` CHAR(43) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `DesktopConnectCode_codeHash_key`(`codeHash`),
    INDEX `DesktopConnectCode_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `DesktopConnectCode` ADD CONSTRAINT `DesktopConnectCode_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
