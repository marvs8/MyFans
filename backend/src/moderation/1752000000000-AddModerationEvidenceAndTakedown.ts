import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Moderation queue completeness (#1613):
 *  - `moderation_flags` gains `evidence` (reporter-supplied context + a
 *    server-captured content snapshot), plus `takedown_at` / `takedown_by`
 *    recorded when a review hides the reported content.
 *  - `posts` gains `moderation_status` / `moderation_hidden_at` /
 *    `moderation_flag_id` so an admin takedown hides the post from list and
 *    feed queries and makes direct fetches return 410 Gone.
 */
export class AddModerationEvidenceAndTakedown1752000000000 implements MigrationInterface {
  name = 'AddModerationEvidenceAndTakedown1752000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "moderation_flags" ADD COLUMN "evidence" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "moderation_flags" ADD COLUMN "takedown_at" TIMESTAMP`,
    );
    await queryRunner.query(
      `ALTER TABLE "moderation_flags" ADD COLUMN "takedown_by" uuid`,
    );

    await queryRunner.query(
      `ALTER TABLE "posts" ADD COLUMN "moderationStatus" character varying(16) NOT NULL DEFAULT 'visible'`,
    );
    await queryRunner.query(
      `ALTER TABLE "posts" ADD COLUMN "moderationHiddenAt" TIMESTAMP`,
    );
    await queryRunner.query(
      `ALTER TABLE "posts" ADD COLUMN "moderationFlagId" uuid`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_posts_moderation_status" ON "posts" ("moderationStatus")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_posts_moderation_status"`);
    await queryRunner.query(
      `ALTER TABLE "posts" DROP COLUMN "moderationFlagId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "posts" DROP COLUMN "moderationHiddenAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "posts" DROP COLUMN "moderationStatus"`,
    );
    await queryRunner.query(
      `ALTER TABLE "moderation_flags" DROP COLUMN "takedown_by"`,
    );
    await queryRunner.query(
      `ALTER TABLE "moderation_flags" DROP COLUMN "takedown_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "moderation_flags" DROP COLUMN "evidence"`,
    );
  }
}
