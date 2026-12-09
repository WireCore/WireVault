-- Runs once on the first start of wirevault_db. The integration tests use
-- their own database so that they never touch development data.
CREATE DATABASE IF NOT EXISTS wirevault_test;
GRANT ALL PRIVILEGES ON wirevault_test.* TO 'wirevault'@'%';
-- `prisma migrate dev` creates and drops a shadow database of this name.
GRANT ALL PRIVILEGES ON `prisma\_migrate\_shadow\_db\_%`.* TO 'wirevault'@'%';
