-- Rollback for 0086. Drops only the columns and index added for web-lead dial status.
DROP INDEX `leadCaptures_dial_idx` ON `leadCaptures`;
ALTER TABLE `leadCaptures` DROP COLUMN `smsFollowUpAt`;
ALTER TABLE `leadCaptures` DROP COLUMN `dialSkipReason`;
ALTER TABLE `leadCaptures` DROP COLUMN `dialStatus`;
ALTER TABLE `leadCaptures` DROP COLUMN `dialedAt`;
ALTER TABLE `leadCaptures` DROP COLUMN `vapiCallId`;
