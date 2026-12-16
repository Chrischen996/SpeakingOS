import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { dateInTimezone } from './date-in-timezone.js';

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getSummary(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { timezone: true },
    });
    const timezone = user?.timezone ?? 'Asia/Shanghai';

    const [streakDays, latest, dueReviews, weeklyAnswers, weakTopics] = await Promise.all([
      this.computeStreak(userId, timezone),
      this.prisma.feedback.findFirst({
        where: { answer: { userId } },
        orderBy: { createdAt: 'desc' },
        select: { bandScore: true, fluencyScore: true, vocabularyScore: true, coherenceScore: true },
      }),
      this.prisma.reviewTask.count({
        where: { userId, status: 'pending', dueAt: { lte: new Date() } },
      }),
      this.prisma.practiceSession.count({
        where: { userId, createdAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } },
      }),
      this.prisma.topicStat.findMany({
        where: { userId, attemptCount: { gt: 0 } },
        orderBy: { avgBand: 'asc' },
        take: 3,
        select: { topic: true, avgBand: true, attemptCount: true },
      }),
    ]);

    return {
      streakDays,
      recentBand: latest ? Number(latest.bandScore) : null,
      latestScores: latest
        ? {
            fluencyScore: Number(latest.fluencyScore),
            vocabularyScore: Number(latest.vocabularyScore),
            coherenceScore: Number(latest.coherenceScore),
          }
        : null,
      weeklyAnswers,
      dueReviews,
      weakTopics: weakTopics.map((topic) => ({
        topic: topic.topic,
        avgBand: topic.avgBand === null ? null : Number(topic.avgBand),
        attempts: topic.attemptCount,
      })),
    };
  }

  async getProgress(userId: string) {
    const rows = await this.prisma.feedback.findMany({
      where: { answer: { userId } },
      orderBy: { createdAt: 'asc' },
      take: 100,
      select: { bandScore: true, createdAt: true },
    });
    return {
      points: rows.map((row) => ({
        date: row.createdAt.toISOString().slice(0, 10),
        bandScore: Number(row.bandScore),
      })),
    };
  }

  private async computeStreak(userId: string, timezone: string): Promise<number> {
    const sessions = await this.prisma.practiceSession.findMany({
      where: { userId, completedAt: { not: null } },
      select: { practiceDate: true },
      orderBy: { practiceDate: 'desc' },
      take: 400,
    });
    const days = new Set(sessions.map((session) => session.practiceDate.toISOString().slice(0, 10)));

    const cursor = new Date(`${dateInTimezone(timezone)}T00:00:00.000Z`);
    // The streak only breaks at end of day: no session yet today still
    // counts yesterday as the streak's last day.
    if (!days.has(cursor.toISOString().slice(0, 10))) {
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    let streak = 0;
    while (days.has(cursor.toISOString().slice(0, 10))) {
      streak += 1;
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    return streak;
  }
}
