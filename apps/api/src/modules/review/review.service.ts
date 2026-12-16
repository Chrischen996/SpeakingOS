import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { completeReviewRequestSchema } from '@speakingos/shared';
import { PrismaService } from '../prisma/prisma.service.js';

type ReviewTaskRow = {
  id: string;
  targetType: string;
  targetId: string;
  prompt: string;
  dueAt: Date;
  intervalDays: number;
  repetition: number;
  status: string;
};

// Spaced-repetition ladder (days) from the design doc's 1/3/7/14 scheme,
// extended with 30d for mastered items.
const INTERVALS_DAYS = [1, 3, 7, 14, 30];

@Injectable()
export class ReviewService {
  constructor(private readonly prisma: PrismaService) {}

  async listToday(userId: string) {
    const rows = await this.prisma.reviewTask.findMany({
      where: { userId, status: 'pending', dueAt: { lte: new Date() } },
      orderBy: { dueAt: 'asc' },
      take: 100,
    });
    return { reviews: rows.map((row) => this.toTask(row)) };
  }

  async complete(userId: string, id: string, input: unknown) {
    const parsed = completeReviewRequestSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const { result } = parsed.data;

    const task = await this.prisma.reviewTask.findFirst({ where: { id, userId } });
    if (!task) throw new NotFoundException('Review task not found');
    if (task.status !== 'pending') {
      throw new ConflictException('Review task is not pending');
    }

    let repetition = task.repetition;
    let easeFactor = task.easeFactor;
    let intervalDays: number;
    if (result === 'remembered') {
      repetition += 1;
      intervalDays = INTERVALS_DAYS[Math.min(repetition, INTERVALS_DAYS.length - 1)];
      easeFactor = Math.min(2.8, easeFactor + 0.1);
    } else if (result === 'fuzzy') {
      intervalDays = INTERVALS_DAYS[Math.min(repetition, INTERVALS_DAYS.length - 1)];
      easeFactor = Math.max(1.3, easeFactor * 0.9);
    } else {
      repetition = 0;
      intervalDays = 1;
      easeFactor = Math.max(1.3, easeFactor - 0.2);
    }

    const now = new Date();
    const dueAt = new Date(now.getTime() + intervalDays * 24 * 60 * 60 * 1000);

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.reviewTask.update({
        where: { id },
        data: { repetition, intervalDays, easeFactor, status: 'pending', lastResult: result, completedAt: now, dueAt },
      });
      if (task.targetType === 'expression') {
        const mastery = result === 'forgot' ? 'new' : repetition >= 2 ? 'mastered' : 'learning';
        // The expression may have been deleted by a re-assessment meanwhile.
        await tx.expression
          .update({ where: { id: task.targetId }, data: { mastery } })
          .catch(() => undefined);
      }
      return row;
    });

    return this.toTask(updated);
  }

  private toTask(row: ReviewTaskRow) {
    return {
      id: row.id,
      targetType: row.targetType,
      targetId: row.targetId,
      prompt: row.prompt,
      dueAt: row.dueAt.toISOString(),
      intervalDays: row.intervalDays,
      repetition: row.repetition,
      status: row.status,
    };
  }
}
