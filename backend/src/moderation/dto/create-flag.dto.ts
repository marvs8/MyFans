import {
  IsEnum,
  IsUUID,
  IsOptional,
  IsString,
  MaxLength,
  IsArray,
  IsUrl,
  ArrayMaxSize,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ContentType, FlagReason } from '../entities/moderation-flag.entity';

export class CreateFlagDto {
  @ApiProperty({ enum: ContentType })
  @IsEnum(ContentType)
  content_type: ContentType;

  @ApiProperty({ description: 'UUID of the content being flagged' })
  @IsUUID()
  content_id: string;

  @ApiProperty({ enum: FlagReason })
  @IsEnum(FlagReason)
  reason: FlagReason;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @ApiPropertyOptional({
    description: 'Links to supporting evidence (e.g. screenshots).',
    type: [String],
    maxItems: 5,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsUrl({}, { each: true })
  evidence_urls?: string[];

  @ApiPropertyOptional({
    maxLength: 1000,
    description: 'Free-text description of the evidence.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  evidence_note?: string;
}
