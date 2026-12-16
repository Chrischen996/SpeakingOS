import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class MemoryService {
  constructor(private readonly prisma: PrismaService) {}

  async listExpressions(userId: string) {
    const rows = await this.prisma.expression.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return {
      expressions: rows.map((row) => ({
        id: row.id,
        text: row.text,
        meaning: row.meaning,
        example: row.example,
        topic: row.topic,
        mastery: row.mastery,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  async listMistakes(userId: string) {
    const rows = await this.prisma.mistake.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return {
      mistakes: rows.map((row) => ({
        id: row.id,
        type: row.type,
        spanText: row.spanText,
        correction: row.correction,
        explanation: row.explanation,
        severity: row.severity,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}
