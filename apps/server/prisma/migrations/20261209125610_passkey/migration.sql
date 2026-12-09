-- CreateTable
CREATE TABLE `Passkey` (
    `id` VARCHAR(191) NOT NULL,
    `name` TEXT NULL,
    `publicKey` TEXT NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `credentialID` VARCHAR(512) NOT NULL,
    `counter` INTEGER NOT NULL,
    `deviceType` VARCHAR(32) NOT NULL,
    `backedUp` BOOLEAN NOT NULL,
    `transports` TEXT NULL,
    `createdAt` DATETIME(3) NULL DEFAULT CURRENT_TIMESTAMP(3),
    `aaguid` VARCHAR(64) NULL,

    INDEX `Passkey_userId_idx`(`userId`),
    INDEX `Passkey_credentialID_idx`(`credentialID`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Passkey` ADD CONSTRAINT `Passkey_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
