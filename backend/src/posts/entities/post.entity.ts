import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  OneToMany,
  Index,
} from 'typeorm';
import { Like } from '../../likes/entities/like.entity';

@Entity('posts')
export class Post {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  title: string;

  @Column({ type: 'text' })
  content: string;

  @Column()
  authorId: string;

  @Column({ default: false })
  isPublished: boolean;

  @Column({ default: false })
  isPremium: boolean;

  @Column({ default: 0 })
  likesCount: number;

  @OneToMany(() => Like, (like) => like.post)
  likes: Like[];

  /**
   * Moderation visibility. `visible` is the normal state; `hidden` means an
   * admin took the post down through the `/moderation` flow. Hidden posts are
   * excluded from list/feed queries and return 410 Gone on direct fetch.
   */
  @Column({ type: 'varchar', length: 16, default: 'visible' })
  @Index()
  moderationStatus: 'visible' | 'hidden';

  /** When the post was hidden by moderation (null while visible). */
  @Column({ type: 'timestamp', nullable: true })
  moderationHiddenAt: Date | null;

  /** The moderation flag whose review caused the current takedown. */
  @Column({ type: 'uuid', nullable: true })
  moderationFlagId: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  /** Soft-delete timestamp. Null when the post is active. */
  @DeleteDateColumn({ nullable: true })
  deletedAt: Date | null;

  /** ID of the user who performed the soft delete (audit trail). */
  @Column({ nullable: true, type: 'varchar' })
  deletedBy: string | null;
}
