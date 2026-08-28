import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  ModerationFlag,
  ModerationStatus,
  ContentType,
} from './entities/moderation-flag.entity';
import { ModerationAuditLog } from './entities/moderation-audit-log.entity';
import { CreateFlagDto } from './dto/create-flag.dto';
import { ReviewFlagDto } from './dto/review-flag.dto';
import { QueryFlagsDto } from './dto/query-flags.dto';
import { PaginatedResponseDto } from '../common/dto';
import { AdminAuditService } from '../admin-audit/admin-audit.service';
import { RequestContextService } from '../common/services/request-context.service';
import { PostsService } from '../posts/posts.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/entities/notification.entity';

@Injectable()
export class ModerationService {
  private readonly logger = new Logger(ModerationService.name);

  constructor(
    @InjectRepository(ModerationFlag)
    private readonly flagRepo: Repository<ModerationFlag>,
    @InjectRepository(ModerationAuditLog)
    private readonly auditRepo: Repository<ModerationAuditLog>,
    private readonly adminAuditService: AdminAuditService,
    private readonly requestContext: RequestContextService,
    private readonly postsService: PostsService,
    private readonly notificationsService: NotificationsService,
  ) {}

  async createFlag(
    reportedBy: string,
    dto: CreateFlagDto,
  ): Promise<ModerationFlag> {
    const existing = await this.flagRepo.findOne({
      where: {
        content_type: dto.content_type,
        content_id: dto.content_id,
        reported_by: reportedBy,
        status: ModerationStatus.PENDING,
      },
    });

    if (existing) {
      throw new ConflictException('You have already flagged this content');
    }

    const flag = this.flagRepo.create({
      content_type: dto.content_type,
      content_id: dto.content_id,
      reason: dto.reason,
      notes: dto.notes ?? null,
      reported_by: reportedBy,
      evidence: await this.buildEvidence(dto),
    });

    return this.flagRepo.save(flag);
  }

  /**
   * Assembles the evidence payload stored with a flag: the reporter's own
   * links/notes plus a server-side snapshot of the content as it looked when
   * the report was filed, so review and audit survive later edits/takedowns.
   */
  private async buildEvidence(
    dto: CreateFlagDto,
  ): Promise<ModerationFlag['evidence']> {
    const evidence: NonNullable<ModerationFlag['evidence']> = {
      captured_at: new Date().toISOString(),
    };

    if (dto.evidence_urls?.length) evidence.reporter_urls = dto.evidence_urls;
    if (dto.evidence_note) evidence.reporter_note = dto.evidence_note;

    if (dto.content_type === ContentType.POST) {
      const snapshot = await this.postsService
        .getModerationSnapshot(dto.content_id)
        .catch(() => null);
      if (snapshot) evidence.snapshot = snapshot;
    }

    return evidence;
  }

  async findAll(
    query: QueryFlagsDto,
  ): Promise<PaginatedResponseDto<ModerationFlag>> {
    const { cursor, limit = 20, status, content_type, content_id } = query;

    const qb = this.flagRepo
      .createQueryBuilder('flag')
      .orderBy('flag.id', 'ASC')
      .take(limit + 1);

    if (cursor) {
      const cursorId = parseInt(cursor, 10);
      if (!isNaN(cursorId)) {
        qb.andWhere('flag.id > :cursorId', { cursorId });
      }
    }

    if (status) qb.andWhere('flag.status = :status', { status });
    if (content_type)
      qb.andWhere('flag.content_type = :content_type', { content_type });
    if (content_id)
      qb.andWhere('flag.content_id = :content_id', { content_id });

    const data = await qb.getMany();
    const hasMore = data.length > limit;
    if (hasMore) {
      data.pop();
    }

    let nextCursor: string | null = null;
    if (data.length > 0) {
      nextCursor = String(data[data.length - 1].id);
    }

    return new PaginatedResponseDto(data, limit, nextCursor, hasMore);
  }

  async findOne(id: string): Promise<ModerationFlag> {
    const flag = await this.flagRepo.findOne({ where: { id } });
    if (!flag) throw new NotFoundException(`Moderation flag ${id} not found`);
    return flag;
  }

  async reviewFlag(
    adminId: string,
    flagId: string,
    dto: ReviewFlagDto,
  ): Promise<ModerationFlag> {
    const flag = await this.findOne(flagId);
    const previousStatus = flag.status;

    flag.status = dto.status;
    flag.reviewed_by = adminId;
    flag.reviewed_at = new Date();
    flag.admin_notes = dto.admin_notes ?? null;
    // Reset queue clock so SLA measures time in the new status
    flag.queued_at = new Date();

    let updated = await this.flagRepo.save(flag);

    // Persist per-flag audit trail (existing, flag-scoped view)
    await this.auditRepo.save(
      this.auditRepo.create({
        flag_id: flagId,
        admin_id: adminId,
        previous_status: previousStatus,
        new_status: dto.status,
        notes: dto.admin_notes ?? null,
      }),
    );

    // Persist to the global, append-only admin audit log (#1568)
    await this.adminAuditService.record({
      actorId: adminId,
      action: 'moderation.flag_reviewed',
      target: flagId,
      payload: {
        previousStatus,
        newStatus: dto.status,
        adminNotes: dto.admin_notes ?? null,
      },
      correlationId: this.requestContext.getCorrelationId(),
    });

    if (dto.takedown !== undefined) {
      updated = await this.applyTakedown(adminId, updated, dto.takedown);
    }

    return updated;
  }

  /**
   * Hides or restores the content a flag points at, records it on the flag,
   * notifies the creator, and writes an admin-audit entry. Currently only
   * posts can be taken down through this flow.
   */
  private async applyTakedown(
    adminId: string,
    flag: ModerationFlag,
    hide: boolean,
  ): Promise<ModerationFlag> {
    if (flag.content_type !== ContentType.POST) {
      throw new BadRequestException(
        `Takedown is not supported for ${flag.content_type} content yet`,
      );
    }

    const { authorId, changed } =
      await this.postsService.applyModerationTakedown(flag.content_id, {
        hidden: hide,
        moderatorId: adminId,
        flagId: flag.id,
      });

    flag.takedown_at = hide ? new Date() : null;
    flag.takedown_by = hide ? adminId : null;
    const saved = await this.flagRepo.save(flag);

    await this.adminAuditService.record({
      actorId: adminId,
      action: hide
        ? 'moderation.content_takedown'
        : 'moderation.content_restored',
      target: flag.content_id,
      payload: {
        flagId: flag.id,
        contentType: flag.content_type,
        reason: flag.reason,
        noChange: !changed,
      },
      correlationId: this.requestContext.getCorrelationId(),
    });

    if (changed) {
      await this.notifyCreator(authorId, flag, hide);
    }

    this.logger.log(
      `Flag ${flag.id}: post ${flag.content_id} ${hide ? 'taken down' : 'restored'} by ${adminId}`,
    );

    return saved;
  }

  private async notifyCreator(
    creatorId: string,
    flag: ModerationFlag,
    hidden: boolean,
  ): Promise<void> {
    const title = hidden
      ? 'Your post was removed'
      : 'Your post has been restored';
    const body = hidden
      ? `A post of yours was removed by our moderation team for: ${flag.reason.replace(/_/g, ' ')}. ` +
        'If you believe this was a mistake, you can appeal from your dashboard.'
      : 'A post of yours that was previously removed has been restored and is visible again.';

    try {
      await this.notificationsService.create({
        user_id: creatorId,
        type: NotificationType.SYSTEM,
        title,
        body,
        metadata: {
          moderationFlagId: flag.id,
          contentType: flag.content_type,
          contentId: flag.content_id,
          reason: flag.reason,
          action: hidden ? 'takedown' : 'restore',
        },
      });
    } catch (err) {
      // A notification failure must not roll back the takedown itself.
      this.logger.error(
        `Failed to notify creator ${creatorId} about flag ${flag.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  async getAuditLog(flagId: string): Promise<ModerationAuditLog[]> {
    await this.findOne(flagId); // ensure flag exists
    return this.auditRepo.find({
      where: { flag_id: flagId },
      order: { created_at: 'ASC' },
    });
  }
}
