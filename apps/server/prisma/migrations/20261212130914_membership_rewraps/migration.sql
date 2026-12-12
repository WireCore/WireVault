-- CreateTable
CREATE TABLE `MembershipRewrap` (
    `memberId` VARCHAR(191) NOT NULL,
    `vaultId` CHAR(36) NOT NULL,
    `keyVersion` INTEGER NOT NULL,
    `publicKey` BINARY(32) NOT NULL,
    `envelope` TEXT NOT NULL,

    PRIMARY KEY (`memberId`, `vaultId`, `keyVersion`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `MembershipRewrap` ADD CONSTRAINT `MembershipRewrap_memberId_fkey` FOREIGN KEY (`memberId`) REFERENCES `Member`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
