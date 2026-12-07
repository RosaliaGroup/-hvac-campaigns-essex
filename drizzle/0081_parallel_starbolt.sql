CREATE TABLE `callQcReviews` (
	`id` int AUTO_INCREMENT NOT NULL,
	`callLogId` int NOT NULL,
	`agentTeamMemberId` int,
	`status` enum('pending','done','skipped','failed') NOT NULL DEFAULT 'pending',
	`score` int,
	`verdict` varchar(20),
	`outcome` varchar(40),
	`review` json,
	`transcript` mediumtext,
	`model` varchar(64),
	`error` text,
	`attempts` int NOT NULL DEFAULT 0,
	`emailedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `callQcReviews_id` PRIMARY KEY(`id`),
	CONSTRAINT `callQcReviews_callLog_uq` UNIQUE(`callLogId`)
);
--> statement-breakpoint
CREATE TABLE `contactImportBatches` (
	`id` int AUTO_INCREMENT NOT NULL,
	`filename` varchar(255) NOT NULL,
	`importedById` int,
	`rowCount` int NOT NULL DEFAULT 0,
	`status` enum('pending_review','released','rolled_back') NOT NULL DEFAULT 'pending_review',
	`releaseAt` timestamp NOT NULL,
	`releasedAt` timestamp,
	`rolledBackAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `contactImportBatches_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `crmCommunications` (
	`id` int AUTO_INCREMENT NOT NULL,
	`externalContactId` int,
	`customerId` int,
	`leadId` int,
	`channel` enum('email','sms','call') NOT NULL,
	`direction` enum('inbound','outbound') NOT NULL,
	`provider` varchar(30) NOT NULL,
	`providerMessageId` varchar(255),
	`providerThreadId` varchar(255),
	`fromAddress` varchar(320),
	`toAddress` varchar(320),
	`subject` varchar(500),
	`body` text,
	`status` varchar(50),
	`occurredAt` timestamp NOT NULL DEFAULT (now()),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `crmCommunications_id` PRIMARY KEY(`id`),
	CONSTRAINT `crmCommunications_provider_message_uq` UNIQUE(`provider`,`providerMessageId`)
);
--> statement-breakpoint
CREATE TABLE `crmExternalContacts` (
	`id` int AUTO_INCREMENT NOT NULL,
	`customerId` int,
	`leadId` int,
	`leadCaptureId` int,
	`name` varchar(255) NOT NULL,
	`company` varchar(255),
	`title` varchar(255),
	`email` varchar(320),
	`phone` varchar(50),
	`propertyName` varchar(255),
	`source` varchar(100),
	`notes` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `crmExternalContacts_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `gbpOAuthConnections` (
	`id` int NOT NULL,
	`accessTokenEncrypted` text NOT NULL,
	`refreshTokenEncrypted` text NOT NULL,
	`expiresAt` timestamp NOT NULL,
	`scope` text,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `gbpOAuthConnections_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `growthCadenceTasks` (
	`id` int AUTO_INCREMENT NOT NULL,
	`cadenceId` int NOT NULL,
	`step` int NOT NULL,
	`channel` enum('sms','call','email') NOT NULL,
	`dueAt` timestamp NOT NULL,
	`status` enum('open','gated','held','done','cancelled','failed') NOT NULL DEFAULT 'open',
	`body` text,
	`dispatchedAt` timestamp,
	`lastError` varchar(500),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `growthCadenceTasks_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `growthCadences` (
	`id` int AUTO_INCREMENT NOT NULL,
	`leadTable` enum('leads','leadCaptures','imported') NOT NULL,
	`leadId` int NOT NULL,
	`contactPhone` varchar(50),
	`contactEmail` varchar(320),
	`firstName` varchar(255),
	`need` varchar(30) NOT NULL DEFAULT 'general',
	`consentStatus` enum('customer','opt_in','unknown') NOT NULL,
	`campaignType` varchar(50) NOT NULL DEFAULT 'lead_cadence',
	`status` enum('active','replied','booked','stopped','nurture') NOT NULL DEFAULT 'active',
	`currentStep` int NOT NULL DEFAULT 0,
	`stoppedReason` varchar(255),
	`b2b` boolean NOT NULL DEFAULT false,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `growthCadences_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `growthTouches` (
	`id` int AUTO_INCREMENT NOT NULL,
	`channel` enum('sms','call','email') NOT NULL,
	`contactPhone` varchar(50),
	`contactEmail` varchar(320),
	`leadTable` enum('leads','leadCaptures','imported','customer'),
	`leadId` int,
	`campaignType` varchar(50) NOT NULL,
	`cadenceId` int,
	`step` int,
	`status` enum('sent','failed','blocked','held') NOT NULL,
	`blockedReason` varchar(60),
	`subject` varchar(255),
	`body` text,
	`providerMessageId` varchar(255),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `growthTouches_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `importedContacts` (
	`id` int AUTO_INCREMENT NOT NULL,
	`batchId` int NOT NULL,
	`name` varchar(255),
	`phone` varchar(50),
	`email` varchar(320),
	`company` varchar(255),
	`address` varchar(500),
	`type` enum('residential','commercial','pm','gc') NOT NULL DEFAULT 'residential',
	`lastJobDate` date,
	`notes` text,
	`consent` enum('customer','opt_in','unknown') NOT NULL DEFAULT 'unknown',
	`status` enum('pending_review','active','removed','rolled_back') NOT NULL DEFAULT 'pending_review',
	`mergedCustomerId` int,
	`cadenceId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `importedContacts_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `jobPhotos` (
	`id` int AUTO_INCREMENT NOT NULL,
	`jobId` int NOT NULL,
	`url` varchar(1024) NOT NULL,
	`category` enum('before','after') NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `jobPhotos_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` int AUTO_INCREMENT NOT NULL,
	`teamMemberId` int NOT NULL,
	`type` varchar(48) NOT NULL,
	`title` varchar(255) NOT NULL,
	`body` text,
	`entityType` varchar(32),
	`entityId` int,
	`link` varchar(255),
	`readAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `notifications_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `opportunityChecklistGroups` (
	`id` int AUTO_INCREMENT NOT NULL,
	`opportunityId` int NOT NULL,
	`name` varchar(120) NOT NULL,
	`sortOrder` int NOT NULL DEFAULT 0,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `opportunityChecklistGroups_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `prospectWorkflowQueue` (
	`id` int AUTO_INCREMENT NOT NULL,
	`email` varchar(320) NOT NULL,
	`name` varchar(255) NOT NULL,
	`company` varchar(255) NOT NULL,
	`title` varchar(255) NOT NULL,
	`verificationUrl` text NOT NULL,
	`evidence` text NOT NULL,
	`phone` varchar(50),
	`smsConsent` boolean NOT NULL DEFAULT false,
	`consentEvidence` text,
	`externalContactId` int,
	`leadId` int,
	`ownerId` int NOT NULL,
	`state` varchar(32) NOT NULL DEFAULT 'queued',
	`emailBody` text NOT NULL,
	`emailMessageId` varchar(255),
	`threadId` varchar(255),
	`smsState` varchar(32) NOT NULL DEFAULT 'consent_required',
	`nextTouchAt` timestamp,
	`touchCount` int NOT NULL DEFAULT 0,
	`followUpAt` timestamp,
	`followUpDoneAt` timestamp,
	`notifiedAt` timestamp,
	`lastError` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `prospectWorkflowQueue_id` PRIMARY KEY(`id`),
	CONSTRAINT `prospectWorkflowQueue_email_uq` UNIQUE(`email`)
);
--> statement-breakpoint
CREATE TABLE `prospectWorkflowSettings` (
	`id` int NOT NULL,
	`enabled` boolean NOT NULL DEFAULT false,
	`ownerId` int,
	`sendHour` varchar(32),
	`sentThisHour` int NOT NULL DEFAULT 0,
	`lastHour` varchar(32),
	`lastRunAt` timestamp,
	`lastError` text,
	CONSTRAINT `prospectWorkflowSettings_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `pushSubscriptions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`teamMemberId` int NOT NULL,
	`endpoint` varchar(512) NOT NULL,
	`p256dh` varchar(255) NOT NULL,
	`auth` varchar(255) NOT NULL,
	`userAgent` varchar(255),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `pushSubscriptions_id` PRIMARY KEY(`id`),
	CONSTRAINT `pushSubscriptions_endpoint_unique` UNIQUE(`endpoint`)
);
--> statement-breakpoint
CREATE TABLE `reviewRequests` (
	`id` int AUTO_INCREMENT NOT NULL,
	`jobId` int,
	`appointmentId` int,
	`customerId` int,
	`phone` varchar(50) NOT NULL,
	`status` enum('pending','sent','responded','reminded','done') NOT NULL DEFAULT 'pending',
	`sentAt` timestamp,
	`score` int,
	`respondedAt` timestamp,
	`reminderSentAt` timestamp,
	`ownerFollowupTaskCreatedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `reviewRequests_id` PRIMARY KEY(`id`),
	CONSTRAINT `reviewRequests_jobId_uq` UNIQUE(`jobId`),
	CONSTRAINT `reviewRequests_appointmentId_uq` UNIQUE(`appointmentId`)
);
--> statement-breakpoint
CREATE TABLE `seoApprovalBatches` (
	`id` int AUTO_INCREMENT NOT NULL,
	`label` varchar(255) NOT NULL,
	`pages` json NOT NULL,
	`diff` json NOT NULL,
	`actorId` int,
	`branch` varchar(255) NOT NULL,
	`commitSha` varchar(64),
	`prUrl` varchar(512),
	`prNumber` int,
	`status` enum('pr_open','merged','reverted','failed') NOT NULL DEFAULT 'pr_open',
	`revertsBatchId` int,
	`holdUntil` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `seoApprovalBatches_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `seoAuditLog` (
	`id` int AUTO_INCREMENT NOT NULL,
	`ts` timestamp NOT NULL DEFAULT (now()),
	`actorId` int,
	`action` enum('draft_generated','draft_discarded','approved_to_pr','pr_opened','merged_detected','revert_opened','reindex_requested','tag_added','tag_removed','vetoed','link_consumed','circuit_breaker_paused','circuit_breaker_resumed','warmup_advanced','warmup_reset','topic_proposed','market_intel_report_generated','market_intel_item_executed','market_intel_item_reverted','market_intel_owner_decision_released') NOT NULL,
	`batchId` int,
	`pagePath` varchar(1024),
	`before` json,
	`after` json,
	`lintResult` json,
	CONSTRAINT `seoAuditLog_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `seoAutopublishState` (
	`id` int NOT NULL,
	`metaWarmupRemaining` int NOT NULL DEFAULT 2,
	`contentWarmupRemaining` int NOT NULL DEFAULT 8,
	`circuitBreakerPaused` boolean NOT NULL DEFAULT false,
	`circuitBreakerReason` text,
	`circuitBreakerPausedAt` timestamp,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `seoAutopublishState_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `seoContentQueue` (
	`id` int AUTO_INCREMENT NOT NULL,
	`title` varchar(255) NOT NULL,
	`targetQuery` varchar(255),
	`audience` varchar(255),
	`brief` text,
	`status` enum('queued','proposed','drafted','in_review','pr_open','published','refresh_due') NOT NULL DEFAULT 'queued',
	`source` varchar(32) NOT NULL DEFAULT 'seed',
	`contentBatchId` int,
	`refreshesSlug` varchar(255),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `seoContentQueue_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `seoIntelAiVisibility` (
	`id` int AUTO_INCREMENT NOT NULL,
	`weekOf` varchar(10) NOT NULL,
	`engine` enum('perplexity','openai','google_ai_overview','claude') NOT NULL,
	`query` varchar(512) NOT NULL,
	`obsKey` varchar(64) NOT NULL,
	`status` enum('ok','no_overview','error') NOT NULL DEFAULT 'ok',
	`named` boolean NOT NULL DEFAULT false,
	`citedUs` boolean NOT NULL DEFAULT false,
	`namedAs` varchar(255),
	`competitors` json,
	`otherCompanies` json,
	`citedDomains` json,
	`citations` json,
	`excerpt` text,
	`error` varchar(255),
	`capturedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `seoIntelAiVisibility_id` PRIMARY KEY(`id`),
	CONSTRAINT `seoIntelAiVisibility_key_uq` UNIQUE(`obsKey`)
);
--> statement-breakpoint
CREATE TABLE `seoIntelCompetitorMetrics` (
	`id` int AUTO_INCREMENT NOT NULL,
	`weekOf` varchar(10) NOT NULL,
	`domain` varchar(255) NOT NULL,
	`metricKey` varchar(64) NOT NULL,
	`data` json NOT NULL,
	`capturedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `seoIntelCompetitorMetrics_id` PRIMARY KEY(`id`),
	CONSTRAINT `seoIntelCompetitorMetrics_key_uq` UNIQUE(`metricKey`)
);
--> statement-breakpoint
CREATE TABLE `seoIntelCompetitorSnapshots` (
	`id` int AUTO_INCREMENT NOT NULL,
	`domain` varchar(255) NOT NULL,
	`pagePath` varchar(512) NOT NULL DEFAULT '/',
	`contentHash` varchar(64) NOT NULL,
	`title` text,
	`metaDescription` text,
	`headings` json,
	`offers` json,
	`capturedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `seoIntelCompetitorSnapshots_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `seoIntelCompetitors` (
	`id` int AUTO_INCREMENT NOT NULL,
	`name` varchar(255) NOT NULL,
	`domain` varchar(255) NOT NULL,
	`status` enum('suggested','confirmed','removed') NOT NULL DEFAULT 'suggested',
	`brandTerms` json,
	`note` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `seoIntelCompetitors_id` PRIMARY KEY(`id`),
	CONSTRAINT `seoIntelCompetitors_domain_uq` UNIQUE(`domain`)
);
--> statement-breakpoint
CREATE TABLE `seoIntelItems` (
	`id` int AUTO_INCREMENT NOT NULL,
	`reportId` int NOT NULL,
	`kind` enum('rising_query','unserved_query','decaying_page','cannibalization','seasonality','competitor_new_offer','competitor_price_change','competitor_warranty_change','competitor_new_page','competitor_service_area_change','competitor_messaging_change','positioning_match','positioning_counter','our_claims_stale','meta_change','internal_link_suggestion','new_post','refresh_post','new_page','jessica_prompt_gap','ads_keyword_suggestion','owner_decision') NOT NULL,
	`title` varchar(255) NOT NULL,
	`evidence` json,
	`suggestion` text,
	`targetQueue` varchar(64),
	`suggestionKey` varchar(255),
	`status` enum('open','accepted','dismissed','expired') NOT NULL DEFAULT 'open',
	`dismissReason` enum('wrong','not_now','off_brand','already_done'),
	`executedBatchId` int,
	`executedPrId` varchar(64),
	`factsBlocked` boolean NOT NULL DEFAULT false,
	`ownerDecisionValue` varchar(255),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `seoIntelItems_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `seoIntelQuerySnapshots` (
	`id` int AUTO_INCREMENT NOT NULL,
	`siteUrl` varchar(512) NOT NULL,
	`query` varchar(512) NOT NULL,
	`page` varchar(1024),
	`clicks` int NOT NULL DEFAULT 0,
	`impressions` int NOT NULL DEFAULT 0,
	`ctr` decimal(8,6) NOT NULL DEFAULT '0',
	`position` decimal(6,2) NOT NULL DEFAULT '0',
	`snapshotDate` varchar(10) NOT NULL,
	`snapshotKey` varchar(64) NOT NULL,
	`capturedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `seoIntelQuerySnapshots_id` PRIMARY KEY(`id`),
	CONSTRAINT `seoIntelQuerySnapshots_key_uq` UNIQUE(`snapshotKey`)
);
--> statement-breakpoint
CREATE TABLE `seoIntelReports` (
	`id` int AUTO_INCREMENT NOT NULL,
	`date` varchar(10) NOT NULL,
	`windowKind` enum('daily','weekly') NOT NULL DEFAULT 'daily',
	`sections` json NOT NULL,
	`summary` text,
	`itemCount` int NOT NULL DEFAULT 0,
	`acceptedCount` int NOT NULL DEFAULT 0,
	`dismissedCount` int NOT NULL DEFAULT 0,
	`executedCount` int NOT NULL DEFAULT 0,
	`circuitPaused` boolean NOT NULL DEFAULT false,
	`gscStale` boolean NOT NULL DEFAULT false,
	`emailSent` boolean NOT NULL DEFAULT false,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `seoIntelReports_id` PRIMARY KEY(`id`),
	CONSTRAINT `seoIntelReports_date_kind_uq` UNIQUE(`date`,`windowKind`)
);
--> statement-breakpoint
CREATE TABLE `seoPageTags` (
	`id` int AUTO_INCREMENT NOT NULL,
	`pagePath` varchar(1024) NOT NULL,
	`pagePathHash` varchar(64) NOT NULL,
	`tag` enum('claims-review','locked','verified-project','illustrative','nightly-candidate') NOT NULL,
	`note` text,
	`createdById` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `seoPageTags_id` PRIMARY KEY(`id`),
	CONSTRAINT `seoPageTags_page_tag_uq` UNIQUE(`pagePathHash`,`tag`)
);
--> statement-breakpoint
CREATE TABLE `socialLaneState` (
	`id` int NOT NULL,
	`circuitBreakerPaused` boolean NOT NULL DEFAULT false,
	`circuitBreakerReason` text,
	`circuitBreakerPausedAt` timestamp,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `socialLaneState_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `socialPosts` MODIFY COLUMN `status` enum('draft','scheduled','posted','failed','held','vetoed','reverted') NOT NULL DEFAULT 'draft';--> statement-breakpoint
ALTER TABLE `teamMembers` MODIFY COLUMN `role` enum('admin','member','viewer','sales') NOT NULL DEFAULT 'member';--> statement-breakpoint
ALTER TABLE `callLogs` ADD `leadCaptureId` int;--> statement-breakpoint
ALTER TABLE `callLogs` ADD `agentTeamMemberId` int;--> statement-breakpoint
ALTER TABLE `jobs` ADD `photoConsent` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `leadCaptures` ADD `consentStatus` enum('customer','opt_in','unknown') DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE `leadCaptures` ADD `formVersion` varchar(32);--> statement-breakpoint
ALTER TABLE `leads` ADD `consentStatus` enum('customer','opt_in','unknown') DEFAULT 'opt_in' NOT NULL;--> statement-breakpoint
ALTER TABLE `opportunities` ADD `archivedAt` timestamp;--> statement-breakpoint
ALTER TABLE `opportunities` ADD `archivedById` int;--> statement-breakpoint
ALTER TABLE `opportunities` ADD `archivedReason` varchar(500);--> statement-breakpoint
ALTER TABLE `opportunityChecklistItems` ADD `groupId` int;--> statement-breakpoint
ALTER TABLE `opportunityChecklistItems` ADD `boardStatus` enum('todo','doing','done') DEFAULT 'todo' NOT NULL;--> statement-breakpoint
ALTER TABLE `opportunityChecklistTemplateItems` ADD `groupName` varchar(120);--> statement-breakpoint
ALTER TABLE `socialPosts` ADD `contentSource` varchar(50);--> statement-breakpoint
ALTER TABLE `socialPosts` ADD `holdUntil` timestamp;--> statement-breakpoint
ALTER TABLE `socialPosts` ADD `vetoedAt` timestamp;--> statement-breakpoint
ALTER TABLE `socialPosts` ADD `revertedAt` timestamp;--> statement-breakpoint
ALTER TABLE `socialPosts` ADD `utmCampaign` varchar(255);--> statement-breakpoint
CREATE INDEX `callQcReviews_agent_idx` ON `callQcReviews` (`agentTeamMemberId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `crmCommunications_contact_idx` ON `crmCommunications` (`externalContactId`,`occurredAt`);--> statement-breakpoint
CREATE INDEX `crmCommunications_thread_idx` ON `crmCommunications` (`providerThreadId`);--> statement-breakpoint
CREATE INDEX `crmExternalContacts_email_idx` ON `crmExternalContacts` (`email`);--> statement-breakpoint
CREATE INDEX `crmExternalContacts_phone_idx` ON `crmExternalContacts` (`phone`);--> statement-breakpoint
CREATE INDEX `growthCadenceTasks_cadenceId_idx` ON `growthCadenceTasks` (`cadenceId`);--> statement-breakpoint
CREATE INDEX `growthCadenceTasks_due_idx` ON `growthCadenceTasks` (`status`,`dueAt`);--> statement-breakpoint
CREATE INDEX `growthCadences_lead_idx` ON `growthCadences` (`leadTable`,`leadId`);--> statement-breakpoint
CREATE INDEX `growthCadences_phone_idx` ON `growthCadences` (`contactPhone`);--> statement-breakpoint
CREATE INDEX `growthCadences_status_idx` ON `growthCadences` (`status`);--> statement-breakpoint
CREATE INDEX `growthTouches_contactCampaign_idx` ON `growthTouches` (`contactPhone`,`campaignType`,`createdAt`);--> statement-breakpoint
CREATE INDEX `growthTouches_emailCampaign_idx` ON `growthTouches` (`contactEmail`,`campaignType`,`createdAt`);--> statement-breakpoint
CREATE INDEX `growthTouches_channel_idx` ON `growthTouches` (`channel`,`createdAt`);--> statement-breakpoint
CREATE INDEX `importedContacts_batchId_idx` ON `importedContacts` (`batchId`);--> statement-breakpoint
CREATE INDEX `importedContacts_phone_idx` ON `importedContacts` (`phone`);--> statement-breakpoint
CREATE INDEX `importedContacts_email_idx` ON `importedContacts` (`email`);--> statement-breakpoint
CREATE INDEX `notifications_inbox_idx` ON `notifications` (`teamMemberId`,`readAt`,`createdAt`);--> statement-breakpoint
CREATE INDEX `opportunityChecklistGroups_opportunityId_idx` ON `opportunityChecklistGroups` (`opportunityId`);--> statement-breakpoint
CREATE INDEX `prospectWorkflowQueue_due_idx` ON `prospectWorkflowQueue` (`state`,`nextTouchAt`);--> statement-breakpoint
CREATE INDEX `pushSubscriptions_teamMemberId_idx` ON `pushSubscriptions` (`teamMemberId`);--> statement-breakpoint
CREATE INDEX `reviewRequests_phone_idx` ON `reviewRequests` (`phone`);--> statement-breakpoint
CREATE INDEX `reviewRequests_status_idx` ON `reviewRequests` (`status`);--> statement-breakpoint
CREATE INDEX `seoApprovalBatches_status_idx` ON `seoApprovalBatches` (`status`);--> statement-breakpoint
CREATE INDEX `seoAuditLog_batchId_idx` ON `seoAuditLog` (`batchId`);--> statement-breakpoint
CREATE INDEX `seoAuditLog_ts_idx` ON `seoAuditLog` (`ts`);--> statement-breakpoint
CREATE INDEX `seoContentQueue_status_idx` ON `seoContentQueue` (`status`);--> statement-breakpoint
CREATE INDEX `seoIntelAiVisibility_week_engine_idx` ON `seoIntelAiVisibility` (`weekOf`,`engine`);--> statement-breakpoint
CREATE INDEX `seoIntelCompetitorMetrics_week_idx` ON `seoIntelCompetitorMetrics` (`weekOf`);--> statement-breakpoint
CREATE INDEX `seoIntelCompetitorSnapshots_domain_page_idx` ON `seoIntelCompetitorSnapshots` (`domain`,`pagePath`,`capturedAt`);--> statement-breakpoint
CREATE INDEX `seoIntelItems_reportId_idx` ON `seoIntelItems` (`reportId`);--> statement-breakpoint
CREATE INDEX `seoIntelItems_suggestionKey_idx` ON `seoIntelItems` (`suggestionKey`);--> statement-breakpoint
CREATE INDEX `seoIntelItems_status_idx` ON `seoIntelItems` (`status`);--> statement-breakpoint
CREATE INDEX `seoIntelQuerySnapshots_date_idx` ON `seoIntelQuerySnapshots` (`snapshotDate`);