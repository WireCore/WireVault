-- DropForeignKey
ALTER TABLE `WcPlan` DROP FOREIGN KEY `WcPlan_orgId_fkey`;

-- DropForeignKey
ALTER TABLE `WcPlan` DROP FOREIGN KEY `WcPlan_userId_fkey`;

-- AddForeignKey
ALTER TABLE `WcPlan` ADD CONSTRAINT `WcPlan_orgId_fkey` FOREIGN KEY (`orgId`) REFERENCES `Organization`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `WcPlan` ADD CONSTRAINT `WcPlan_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- A plan belongs to exactly one of an organisation and an account. Prisma
-- has no syntax for a CHECK constraint; it lives only here.
ALTER TABLE `WcPlan` ADD CONSTRAINT `WcPlan_scope_check`
    CHECK ((`orgId` IS NULL) <> (`userId` IS NULL));
