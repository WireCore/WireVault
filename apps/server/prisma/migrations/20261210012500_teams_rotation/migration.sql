-- DropIndex
DROP INDEX `KeyRequest_kind_orgId_memberId_vaultId_keyId_key` ON `KeyRequest`;

-- AlterTable
ALTER TABLE `Session` ADD COLUMN `activeTeamId` TEXT NULL;

-- AlterTable
ALTER TABLE `Vault` ADD COLUMN `exposedAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `Invitation` ADD COLUMN `teamId` TEXT NULL;

-- AlterTable
ALTER TABLE `KeyRequest` ADD COLUMN `teamId` VARCHAR(191) NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE `Team` (
    `id` VARCHAR(191) NOT NULL,
    `name` TEXT NOT NULL,
    `memberCount` INTEGER NOT NULL DEFAULT 0,
    `organizationId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL,
    `updatedAt` DATETIME(3) NULL,
    `kind` VARCHAR(8) NOT NULL DEFAULT 'custom',

    INDEX `Team_organizationId_idx`(`organizationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `TeamMember` (
    `id` VARCHAR(191) NOT NULL,
    `teamId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `membershipKey` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NULL,

    UNIQUE INDEX `TeamMember_membershipKey_key`(`membershipKey`),
    INDEX `TeamMember_teamId_idx`(`teamId`),
    INDEX `TeamMember_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `TeamKey` (
    `teamId` VARCHAR(191) NOT NULL,
    `keyId` INTEGER NOT NULL,
    `publicKey` BINARY(32) NOT NULL,
    `stale` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`teamId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `TeamKeyGrant` (
    `id` VARCHAR(191) NOT NULL,
    `teamId` VARCHAR(191) NOT NULL,
    `granteeType` VARCHAR(8) NOT NULL,
    `granteeId` VARCHAR(191) NOT NULL,
    `keyId` INTEGER NOT NULL,
    `envelope` TEXT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `TeamKeyGrant_granteeId_idx`(`granteeId`),
    UNIQUE INDEX `TeamKeyGrant_teamId_granteeType_granteeId_keyId_key`(`teamId`, `granteeType`, `granteeId`, `keyId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `KeyRequest_kind_orgId_memberId_vaultId_teamId_keyId_key` ON `KeyRequest`(`kind`, `orgId`, `memberId`, `vaultId`, `teamId`, `keyId`);

-- AddForeignKey
ALTER TABLE `Team` ADD CONSTRAINT `Team_organizationId_fkey` FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamMember` ADD CONSTRAINT `TeamMember_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamMember` ADD CONSTRAINT `TeamMember_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamKey` ADD CONSTRAINT `TeamKey_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamKeyGrant` ADD CONSTRAINT `TeamKeyGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

