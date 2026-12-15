-- CreateTable
CREATE TABLE `Send` (
    `id` CHAR(36) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(8) NOT NULL,
    `blobId` CHAR(36) NOT NULL,
    `size` INTEGER NOT NULL,
    `meta` TEXT NOT NULL,
    `kdfSalt` BINARY(16) NULL,
    `kdfParams` JSON NULL,
    `proofHash` BINARY(32) NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `maxViews` INTEGER NULL,
    `views` INTEGER NOT NULL DEFAULT 0,
    `hideSender` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Send_blobId_key`(`blobId`),
    INDEX `Send_ownerId_idx`(`ownerId`),
    INDEX `Send_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SendToken` (
    `hash` BINARY(32) NOT NULL,
    `sendId` CHAR(36) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `usedAt` DATETIME(3) NULL,

    INDEX `SendToken_sendId_idx`(`sendId`),
    PRIMARY KEY (`hash`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SendRequest` (
    `id` CHAR(36) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `vaultId` CHAR(36) NOT NULL,
    `privateKey` TEXT NOT NULL,
    `publicKeyHash` BINARY(32) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `maxSubmissions` INTEGER NOT NULL DEFAULT 1,
    `submissions` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `SendRequest_ownerId_idx`(`ownerId`),
    INDEX `SendRequest_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SendSubmission` (
    `id` CHAR(36) NOT NULL,
    `requestId` CHAR(36) NOT NULL,
    `blobId` CHAR(36) NOT NULL,
    `size` INTEGER NOT NULL,
    `key` TEXT NOT NULL,
    `meta` TEXT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `SendSubmission_blobId_key`(`blobId`),
    INDEX `SendSubmission_requestId_idx`(`requestId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Send` ADD CONSTRAINT `Send_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SendRequest` ADD CONSTRAINT `SendRequest_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SendSubmission` ADD CONSTRAINT `SendSubmission_requestId_fkey` FOREIGN KEY (`requestId`) REFERENCES `SendRequest`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
