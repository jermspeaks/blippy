CREATE TABLE `book_reading` (
	`blip_id` text PRIMARY KEY NOT NULL,
	`status` text DEFAULT 'unread' NOT NULL,
	`updated_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`blip_id`) REFERENCES `blips`(`id`) ON UPDATE no action ON DELETE cascade
);
