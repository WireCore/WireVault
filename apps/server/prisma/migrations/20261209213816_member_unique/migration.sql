-- CreateIndex
CREATE UNIQUE INDEX `Member_organizationId_userId_key` ON `Member`(`organizationId`, `userId`);
