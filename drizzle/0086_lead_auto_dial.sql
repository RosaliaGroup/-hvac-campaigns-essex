-- 0086: dial status on leadCaptures for the web-lead Jessica call.
--
-- NOT applied — for manual apply per drizzle/README.md (migrations are never
-- applied by deploy or by an agent). Additive only. Existing rows stay NULL,
-- so enabling VAPI_AUTO_DIAL_ENABLED does not redial historical leads.
--
-- Apply this BEFORE setting VAPI_AUTO_DIAL_ENABLED=true. Until these columns
-- exist, the auto-dial path fails closed and does not place a call.
--
-- Rollback: drizzle/0086_lead_auto_dial.down.sql

ALTER TABLE `leadCaptures` ADD `vapiCallId` varchar(64);--> statement-breakpoint
ALTER TABLE `leadCaptures` ADD `dialedAt` timestamp NULL;--> statement-breakpoint
ALTER TABLE `leadCaptures` ADD `dialStatus` varchar(32);--> statement-breakpoint
ALTER TABLE `leadCaptures` ADD `dialSkipReason` varchar(64);--> statement-breakpoint
ALTER TABLE `leadCaptures` ADD `smsFollowUpAt` timestamp NULL;--> statement-breakpoint
CREATE INDEX `leadCaptures_dial_idx` ON `leadCaptures` (`dialStatus`, `smsFollowUpAt`);
