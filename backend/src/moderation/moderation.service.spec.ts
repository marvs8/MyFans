import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ModerationService } from './moderation.service';
import {
  ModerationFlag,
  ModerationStatus,
  ContentType,
  FlagReason,
} from './entities/moderation-flag.entity';
import { ModerationAuditLog } from './entities/moderation-audit-log.entity';
import { AdminAuditService } from '../admin-audit/admin-audit.service';
import { RequestContextService } from '../common/services/request-context.service';
import { PostsService } from '../posts/posts.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/entities/notification.entity';

const mockFlagRepo = () => ({
  create: jest.fn(),
  save: jest.fn(),
  findOne: jest.fn(),
  createQueryBuilder: jest.fn(),
});

const mockAuditRepo = () => ({
  create: jest.fn(),
  save: jest.fn(),
  find: jest.fn(),
});

const ADMIN_ID = 'admin-uuid';
const USER_ID = 'user-uuid';
const FLAG_ID = 'flag-uuid';
const POST_ID = 'post-uuid';
const AUTHOR_ID = 'author-uuid';

const baseFlag = (): ModerationFlag =>
  ({
    id: FLAG_ID,
    content_type: ContentType.POST,
    content_id: POST_ID,
    reason: FlagReason.SPAM,
    notes: null,
    reported_by: USER_ID,
    status: ModerationStatus.PENDING,
    reviewed_by: null,
    reviewed_at: null,
    admin_notes: null,
    evidence: null,
    takedown_at: null,
    takedown_by: null,
    queued_at: new Date(),
    created_at: new Date(),
    updated_at: new Date(),
  }) as ModerationFlag;

describe('ModerationService', () => {
  let service: ModerationService;
  let flagRepo: ReturnType<typeof mockFlagRepo>;
  let auditRepo: ReturnType<typeof mockAuditRepo>;
  let adminAudit: { record: jest.Mock };
  let postsService: {
    getModerationSnapshot: jest.Mock;
    applyModerationTakedown: jest.Mock;
  };
  let notifications: { create: jest.Mock };

  beforeEach(async () => {
    adminAudit = { record: jest.fn().mockResolvedValue(undefined) };
    postsService = {
      getModerationSnapshot: jest.fn().mockResolvedValue(null),
      applyModerationTakedown: jest
        .fn()
        .mockResolvedValue({ authorId: AUTHOR_ID, changed: true }),
    };
    notifications = { create: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ModerationService,
        {
          provide: getRepositoryToken(ModerationFlag),
          useFactory: mockFlagRepo,
        },
        {
          provide: getRepositoryToken(ModerationAuditLog),
          useFactory: mockAuditRepo,
        },
        { provide: AdminAuditService, useValue: adminAudit },
        {
          provide: RequestContextService,
          useValue: { getCorrelationId: () => 'corr-1' },
        },
        { provide: PostsService, useValue: postsService },
        { provide: NotificationsService, useValue: notifications },
      ],
    }).compile();

    service = module.get(ModerationService);
    flagRepo = module.get(getRepositoryToken(ModerationFlag));
    auditRepo = module.get(getRepositoryToken(ModerationAuditLog));

    flagRepo.create.mockImplementation((v: unknown) => v);
    flagRepo.save.mockImplementation((v: unknown) => Promise.resolve(v));
    auditRepo.create.mockImplementation((v: unknown) => v);
    auditRepo.save.mockResolvedValue({});
  });

  describe('createFlag', () => {
    const dto = {
      content_type: ContentType.POST,
      content_id: POST_ID,
      reason: FlagReason.SPAM,
    };

    it('creates a flag and captures a content snapshot as evidence', async () => {
      flagRepo.findOne.mockResolvedValue(null);
      postsService.getModerationSnapshot.mockResolvedValue({
        id: POST_ID,
        title: 'bad',
        content: 'spam spam',
        authorId: AUTHOR_ID,
      });

      const result = await service.createFlag(USER_ID, dto);

      expect(postsService.getModerationSnapshot).toHaveBeenCalledWith(POST_ID);
      expect(result.evidence?.snapshot).toMatchObject({ id: POST_ID });
      expect(result.evidence?.captured_at).toEqual(expect.any(String));
    });

    it('stores reporter-supplied evidence urls and note', async () => {
      flagRepo.findOne.mockResolvedValue(null);

      const result = await service.createFlag(USER_ID, {
        ...dto,
        evidence_urls: ['https://example.com/shot.png'],
        evidence_note: 'see the second paragraph',
      });

      expect(result.evidence?.reporter_urls).toEqual([
        'https://example.com/shot.png',
      ]);
      expect(result.evidence?.reporter_note).toBe('see the second paragraph');
    });

    it('still creates the flag when the snapshot lookup fails', async () => {
      flagRepo.findOne.mockResolvedValue(null);
      postsService.getModerationSnapshot.mockRejectedValue(new Error('boom'));

      const result = await service.createFlag(USER_ID, dto);

      expect(result.evidence?.snapshot).toBeUndefined();
      expect(flagRepo.save).toHaveBeenCalled();
    });

    it('throws ConflictException when a duplicate pending flag exists', async () => {
      flagRepo.findOne.mockResolvedValue(baseFlag());
      await expect(service.createFlag(USER_ID, dto)).rejects.toThrow(
        ConflictException,
      );
    });
  });

  describe('findOne', () => {
    it('returns the flag when found', async () => {
      const flag = baseFlag();
      flagRepo.findOne.mockResolvedValue(flag);
      await expect(service.findOne(FLAG_ID)).resolves.toBe(flag);
    });

    it('throws NotFoundException when missing', async () => {
      flagRepo.findOne.mockResolvedValue(null);
      await expect(service.findOne(FLAG_ID)).rejects.toThrow(NotFoundException);
    });
  });

  describe('reviewFlag', () => {
    it('updates status, writes both audit trails, and resets queued_at', async () => {
      flagRepo.findOne.mockResolvedValue(baseFlag());
      const before = Date.now();

      const result = await service.reviewFlag(ADMIN_ID, FLAG_ID, {
        status: ModerationStatus.APPROVED,
        admin_notes: 'valid report',
      });

      expect(result.status).toBe(ModerationStatus.APPROVED);
      expect(result.reviewed_by).toBe(ADMIN_ID);
      expect(result.queued_at.getTime()).toBeGreaterThanOrEqual(before);
      expect(auditRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          flag_id: FLAG_ID,
          admin_id: ADMIN_ID,
          previous_status: ModerationStatus.PENDING,
          new_status: ModerationStatus.APPROVED,
        }),
      );
      expect(adminAudit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'moderation.flag_reviewed' }),
      );
    });

    it('does not touch content when takedown is omitted', async () => {
      flagRepo.findOne.mockResolvedValue(baseFlag());

      await service.reviewFlag(ADMIN_ID, FLAG_ID, {
        status: ModerationStatus.REJECTED,
      });

      expect(postsService.applyModerationTakedown).not.toHaveBeenCalled();
      expect(notifications.create).not.toHaveBeenCalled();
    });

    it('hides the post, stamps the flag, audits, and notifies the creator on takedown', async () => {
      flagRepo.findOne.mockResolvedValue(baseFlag());

      const result = await service.reviewFlag(ADMIN_ID, FLAG_ID, {
        status: ModerationStatus.APPROVED,
        takedown: true,
      });

      expect(postsService.applyModerationTakedown).toHaveBeenCalledWith(
        POST_ID,
        {
          hidden: true,
          moderatorId: ADMIN_ID,
          flagId: FLAG_ID,
        },
      );
      expect(result.takedown_at).toBeInstanceOf(Date);
      expect(result.takedown_by).toBe(ADMIN_ID);
      expect(adminAudit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'moderation.content_takedown' }),
      );
      expect(notifications.create).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: AUTHOR_ID,
          type: NotificationType.SYSTEM,
          metadata: expect.objectContaining({
            moderationFlagId: FLAG_ID,
            action: 'takedown',
          }),
        }),
      );
    });

    it('restores the post and clears takedown fields when takedown is false', async () => {
      const flag = baseFlag();
      flag.takedown_at = new Date();
      flag.takedown_by = ADMIN_ID;
      flagRepo.findOne.mockResolvedValue(flag);

      const result = await service.reviewFlag(ADMIN_ID, FLAG_ID, {
        status: ModerationStatus.REJECTED,
        takedown: false,
      });

      expect(postsService.applyModerationTakedown).toHaveBeenCalledWith(
        POST_ID,
        {
          hidden: false,
          moderatorId: ADMIN_ID,
          flagId: FLAG_ID,
        },
      );
      expect(result.takedown_at).toBeNull();
      expect(result.takedown_by).toBeNull();
      expect(adminAudit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'moderation.content_restored' }),
      );
    });

    it('rejects takedown for non-post content', async () => {
      const flag = baseFlag();
      flag.content_type = ContentType.COMMENT;
      flagRepo.findOne.mockResolvedValue(flag);

      await expect(
        service.reviewFlag(ADMIN_ID, FLAG_ID, {
          status: ModerationStatus.APPROVED,
          takedown: true,
        }),
      ).rejects.toThrow(BadRequestException);
      expect(postsService.applyModerationTakedown).not.toHaveBeenCalled();
    });

    it('skips the creator notification when the post was already hidden', async () => {
      flagRepo.findOne.mockResolvedValue(baseFlag());
      postsService.applyModerationTakedown.mockResolvedValue({
        authorId: AUTHOR_ID,
        changed: false,
      });

      await service.reviewFlag(ADMIN_ID, FLAG_ID, {
        status: ModerationStatus.APPROVED,
        takedown: true,
      });

      expect(notifications.create).not.toHaveBeenCalled();
    });

    it('does not fail the takedown if the notification throws', async () => {
      flagRepo.findOne.mockResolvedValue(baseFlag());
      notifications.create.mockRejectedValue(new Error('mailer down'));

      await expect(
        service.reviewFlag(ADMIN_ID, FLAG_ID, {
          status: ModerationStatus.APPROVED,
          takedown: true,
        }),
      ).resolves.toEqual(expect.objectContaining({ takedown_by: ADMIN_ID }));
    });
  });

  describe('getAuditLog', () => {
    it('returns audit entries for a flag', async () => {
      const entries = [{ id: 'log-1', flag_id: FLAG_ID }];
      flagRepo.findOne.mockResolvedValue(baseFlag());
      auditRepo.find.mockResolvedValue(entries);

      await expect(service.getAuditLog(FLAG_ID)).resolves.toEqual(entries);
    });

    it('throws NotFoundException for an unknown flag', async () => {
      flagRepo.findOne.mockResolvedValue(null);
      await expect(service.getAuditLog('bad-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
