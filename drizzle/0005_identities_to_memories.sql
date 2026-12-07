-- The identity page is gone. Who someone said they are becoming is kept as
-- what the assistant reads about them: a goal memory, in its own words.
-- Then the identities go, and their edges with them (ON DELETE CASCADE).
INSERT INTO `nodes` (`user_id`, `type`, `properties`, `created_at`, `updated_at`)
SELECT `user_id`, 'Memory',
  json_object('text', 'Wants to become ' || trim(json_extract(`properties`, '$.name')), 'category', 'goal', 'source', 'chat'),
  `created_at`, `updated_at`
FROM `nodes`
WHERE `type` = 'Identity' AND trim(coalesce(json_extract(`properties`, '$.name'), '')) <> '';
--> statement-breakpoint
DELETE FROM `nodes` WHERE `type` = 'Identity';
--> statement-breakpoint
DELETE FROM `node_types` WHERE `name` = 'Identity';
