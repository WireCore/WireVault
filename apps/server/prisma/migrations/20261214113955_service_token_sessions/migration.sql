-- AlterTable
ALTER TABLE `Session` ADD COLUMN `serviceTokenId` VARCHAR(191) NULL;

-- CreateIndex
CREATE INDEX `Session_serviceTokenId_idx` ON `Session`(`serviceTokenId`);

-- AddForeignKey
ALTER TABLE `Session` ADD CONSTRAINT `Session_serviceTokenId_fkey` FOREIGN KEY (`serviceTokenId`) REFERENCES `ServiceToken`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
