-- CreateTable
CREATE TABLE `SsoProvider` (
    `id` VARCHAR(191) NOT NULL,
    `issuer` TEXT NOT NULL,
    `oidcConfig` TEXT NULL,
    `samlConfig` TEXT NULL,
    `userId` VARCHAR(191) NULL,
    `providerId` VARCHAR(191) NOT NULL,
    `organizationId` VARCHAR(191) NULL,
    `domain` TEXT NOT NULL,

    UNIQUE INDEX `SsoProvider_providerId_key`(`providerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
