-- AlterTable
ALTER TABLE `User` ADD COLUMN `notifyExport` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `notifyNewDevice` BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE `SeenDevice` (
    `userId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(3) NOT NULL,
    `hash` CHAR(64) NOT NULL,
    `lastSeen` DATETIME(3) NOT NULL,

    PRIMARY KEY (`userId`, `kind`, `hash`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SecurityMailState` (
    `userId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(32) NOT NULL,
    `lastSentAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`userId`, `kind`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `KeyProofFailure` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `KeyProofFailure_userId_at_idx`(`userId`, `at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `SeenDevice` ADD CONSTRAINT `SeenDevice_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SecurityMailState` ADD CONSTRAINT `SecurityMailState_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `KeyProofFailure` ADD CONSTRAINT `KeyProofFailure_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
