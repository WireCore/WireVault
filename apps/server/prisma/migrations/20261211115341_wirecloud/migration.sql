-- AlterTable
ALTER TABLE `Member` ADD COLUMN `dormantAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `Team` ADD COLUMN `dormantAt` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `ExternalRef` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `entityType` VARCHAR(8) NOT NULL,
    `localId` VARCHAR(64) NOT NULL,
    `issuer` VARCHAR(255) NOT NULL,
    `externalId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ExternalRef_entityType_issuer_externalId_key`(`entityType`, `issuer`, `externalId`),
    UNIQUE INDEX `ExternalRef_entityType_localId_key`(`entityType`, `localId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `WcEvent` (
    `id` VARCHAR(191) NOT NULL,
    `appliedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `WcSequence` (
    `scope` VARCHAR(200) NOT NULL,
    `sequence` BIGINT NOT NULL,

    PRIMARY KEY (`scope`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `WcPlan` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `orgId` VARCHAR(191) NULL,
    `userId` VARCHAR(191) NULL,
    `planKey` VARCHAR(64) NULL,
    `limits` JSON NULL,
    `suspendedAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `WcPlan_orgId_key`(`orgId`),
    UNIQUE INDEX `WcPlan_userId_key`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `WcSeatRefusal` (
    `userId` VARCHAR(191) NOT NULL,
    `orgId` VARCHAR(191) NOT NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`userId`, `orgId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `WcPlan` ADD CONSTRAINT `WcPlan_orgId_fkey` FOREIGN KEY (`orgId`) REFERENCES `Organization`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `WcPlan` ADD CONSTRAINT `WcPlan_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `WcSeatRefusal` ADD CONSTRAINT `WcSeatRefusal_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `WcSeatRefusal` ADD CONSTRAINT `WcSeatRefusal_orgId_fkey` FOREIGN KEY (`orgId`) REFERENCES `Organization`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
