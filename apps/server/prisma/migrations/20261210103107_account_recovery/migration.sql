-- AlterTable
ALTER TABLE `MembershipKey` ADD COLUMN `recoveryOrgKeyId` INTEGER NULL,
    ADD COLUMN `recoveryWrap` TEXT NULL,
    ADD COLUMN `stale` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `OrgKey` ADD COLUMN `recoveryEnabled` BOOLEAN NOT NULL DEFAULT false;
