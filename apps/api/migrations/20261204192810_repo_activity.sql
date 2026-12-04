ALTER TABLE `github_installation` ADD `repos_listed_at` integer;--> statement-breakpoint
ALTER TABLE `github_repository` ADD `pushed_at` integer;--> statement-breakpoint
ALTER TABLE `github_repository` ADD `archived` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `github_repository` ADD `fork` integer DEFAULT false NOT NULL;