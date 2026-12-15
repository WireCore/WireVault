-- AlterTable
ALTER TABLE `UserKeyWrap` ADD COLUMN `emergencyContactId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `VaultGrant` ADD COLUMN `emergencyContactId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `EmergencyContact` (
    `id` VARCHAR(191) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `email` VARCHAR(255) NOT NULL,
    `granteeId` VARCHAR(191) NULL,
    `kind` VARCHAR(16) NOT NULL,
    `waitDays` INTEGER NOT NULL,
    `state` VARCHAR(16) NOT NULL,
    `granteeKeyId` INTEGER NULL,
    `ownerKeyId` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `acceptedAt` DATETIME(3) NULL,
    `readyAt` DATETIME(3) NULL,
    `requestedAt` DATETIME(3) NULL,
    `remindedAt` DATETIME(3) NULL,
    `rejectedAt` DATETIME(3) NULL,
    `grantedAt` DATETIME(3) NULL,
    `revokedAt` DATETIME(3) NULL,

    INDEX `EmergencyContact_ownerId_idx`(`ownerId`),
    INDEX `EmergencyContact_granteeId_idx`(`granteeId`),
    INDEX `EmergencyContact_email_idx`(`email`),
    INDEX `EmergencyContact_state_idx`(`state`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `UserKeyWrap_emergencyContactId_idx` ON `UserKeyWrap`(`emergencyContactId`);

-- CreateIndex
CREATE INDEX `VaultGrant_emergencyContactId_idx` ON `VaultGrant`(`emergencyContactId`);

-- AddForeignKey
ALTER TABLE `UserKeyWrap` ADD CONSTRAINT `UserKeyWrap_emergencyContactId_fkey` FOREIGN KEY (`emergencyContactId`) REFERENCES `EmergencyContact`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `VaultGrant` ADD CONSTRAINT `VaultGrant_emergencyContactId_fkey` FOREIGN KEY (`emergencyContactId`) REFERENCES `EmergencyContact`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `EmergencyContact` ADD CONSTRAINT `EmergencyContact_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `EmergencyContact` ADD CONSTRAINT `EmergencyContact_granteeId_fkey` FOREIGN KEY (`granteeId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
