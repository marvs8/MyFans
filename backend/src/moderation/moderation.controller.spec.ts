import { Reflector } from '@nestjs/core';
import { ModerationController } from './moderation.controller';
import { ModerationService } from './moderation.service';
import { ModerationSlaService } from './moderation-sla.service';
import { ROLES_KEY } from '../auth-module/decorators/roles.decorator';
import { UserRole } from '../common/enums/user-role.enum';
import { RolesGuard } from '../auth-module/guards/roles.guard';
import { ExecutionContext } from '@nestjs/common';

describe('ModerationController RBAC', () => {
  const reflector = new Reflector();

  const requiredRoles = (method: keyof ModerationController) =>
    reflector.get<UserRole[]>(
      ROLES_KEY,
      ModerationController.prototype[method] as (...args: unknown[]) => unknown,
    );

  it('leaves fan reporting open to any authenticated user', () => {
    expect(requiredRoles('createFlag')).toBeUndefined();
  });

  it.each<[keyof ModerationController]>([
    ['findAll'],
    ['findOne'],
    ['reviewFlag'],
    ['getAuditLog'],
    ['getSla'],
  ])('restricts %s to admins', (method) => {
    expect(requiredRoles(method)).toEqual([UserRole.ADMIN]);
  });

  describe('RolesGuard enforcement', () => {
    const guard = new RolesGuard(reflector);

    const contextFor = (
      handler: (...args: unknown[]) => unknown,
      role: UserRole,
    ): ExecutionContext =>
      ({
        getHandler: () => handler,
        getClass: () => ModerationController,
        switchToHttp: () => ({
          getRequest: () => ({ user: { userId: 'u1', role } }),
        }),
      }) as unknown as ExecutionContext;

    it('blocks a non-admin from deciding a flag', () => {
      const ctx = contextFor(
        ModerationController.prototype.reviewFlag,
        UserRole.USER,
      );
      expect(guard.canActivate(ctx)).toBe(false);
    });

    it('allows an admin to decide a flag', () => {
      const ctx = contextFor(
        ModerationController.prototype.reviewFlag,
        UserRole.ADMIN,
      );
      expect(guard.canActivate(ctx)).toBe(true);
    });
  });

  it('can be constructed with its service deps', () => {
    const controller = new ModerationController(
      {} as ModerationService,
      {} as ModerationSlaService,
    );
    expect(controller).toBeInstanceOf(ModerationController);
  });
});
