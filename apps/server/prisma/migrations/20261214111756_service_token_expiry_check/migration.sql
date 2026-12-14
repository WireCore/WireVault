-- An automation token (`kind` `token`) always expires. Prisma has no syntax
-- for a CHECK constraint; it lives only here.
ALTER TABLE `ServiceToken` ADD CONSTRAINT `ServiceToken_token_expiry_check`
    CHECK (`kind` <> 'token' OR `expiresAt` IS NOT NULL);
