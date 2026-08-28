import {
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ModerationStatus } from '../entities/moderation-flag.entity';

const ALLOWED = [
  ModerationStatus.APPROVED,
  ModerationStatus.REJECTED,
  ModerationStatus.UNDER_REVIEW,
];

export class ReviewFlagDto {
  @ApiProperty({ enum: ALLOWED, description: 'New moderation status' })
  @IsEnum(ALLOWED, {
    message: 'status must be approved, rejected, or under_review',
  })
  status: ModerationStatus;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  admin_notes?: string;

  /**
   * Takedown decision for the reported content:
   *  - `true`  → hide the content (public fetches return 410, feed excludes
   *    it) and notify the creator.
   *  - `false` → restore content that a previous review of this flag hid.
   *  - omitted → leave the content's visibility unchanged.
   */
  @ApiPropertyOptional({
    description:
      'true hides the reported content and notifies the creator; false restores it.',
  })
  @IsOptional()
  @IsBoolean()
  takedown?: boolean;
}
