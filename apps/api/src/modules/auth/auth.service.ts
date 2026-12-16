import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  loginRequestSchema,
  refreshRequestSchema,
  registerRequestSchema,
  updateProfileRequestSchema,
} from '@speakingos/shared';
import type { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service.js';
import { resolveJwtSecret } from './jwt-secret.js';

type TokenPayload = {
  sub: string;
  email: string;
  type: 'access' | 'refresh';
};

const publicProfileSelect = {
  id: true,
  email: true,
  targetBand: true,
  currentBandEstimate: true,
  examDate: true,
  timezone: true,
  nativeLanguage: true,
  onboardingStatus: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

type PublicProfileRow = Prisma.UserGetPayload<{ select: typeof publicProfileSelect }>;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async register(input: unknown) {
    const parsed = registerRequestSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const { email, password } = parsed.data;

    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException('An account with this email already exists');
    }

    const user = await this.prisma.user.create({
      data: { email, passwordHash: await bcrypt.hash(password, 10) },
      select: publicProfileSelect,
    });
    return { user: this.toProfile(user), ...this.issueTokens(user) };
  }

  async login(input: unknown) {
    const parsed = loginRequestSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const { email, password } = parsed.data;

    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new UnauthorizedException('Invalid email or password');
    }
    return { user: this.toProfile(user), ...this.issueTokens(user) };
  }

  async refresh(input: unknown) {
    const parsed = refreshRequestSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());

    let payload: TokenPayload;
    try {
      payload = await this.jwt.verifyAsync<TokenPayload>(parsed.data.refreshToken, {
        secret: this.refreshSecret(),
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    if (payload.type !== 'refresh' || !payload.sub) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: publicProfileSelect,
    });
    if (!user) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    return this.issueTokens(user);
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: publicProfileSelect,
    });
    if (!user) throw new NotFoundException('User not found');
    return this.toProfile(user);
  }

  async updateProfile(userId: string, input: unknown) {
    const parsed = updateProfileRequestSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const body = parsed.data;

    const data: {
      targetBand?: number;
      examDate?: Date | null;
      timezone?: string;
      nativeLanguage?: string | null;
    } = {};
    if (body.targetBand !== undefined) data.targetBand = body.targetBand;
    if (body.examDate !== undefined) {
      data.examDate = body.examDate === null ? null : new Date(`${body.examDate}T00:00:00.000Z`);
    }
    if (body.timezone !== undefined) data.timezone = body.timezone;
    if (body.nativeLanguage !== undefined) data.nativeLanguage = body.nativeLanguage;

    const user = await this.prisma.user.update({
      where: { id: userId },
      data,
      select: publicProfileSelect,
    });
    return this.toProfile(user);
  }

  private issueTokens(user: { id: string; email: string }) {
    const base: Omit<TokenPayload, 'type'> = { sub: user.id, email: user.email };
    return {
      // MVP sessions are long-lived (30d access) so the web cookie and the
      // desktop's pasted token do not need a refresh dance; /auth/refresh
      // with the 90d refresh token still rotates a pair when needed.
      accessToken: this.jwt.sign(
        { ...base, type: 'access' },
        { expiresIn: this.config.get<string>('JWT_ACCESS_EXPIRES_IN') ?? '30d' },
      ),
      refreshToken: this.jwt.sign(
        { ...base, type: 'refresh' },
        {
          secret: this.refreshSecret(),
          expiresIn: this.config.get<string>('JWT_REFRESH_EXPIRES_IN') ?? '90d',
        },
      ),
    };
  }

  private refreshSecret(): string {
    return resolveJwtSecret(this.config.get<string>('JWT_REFRESH_SECRET'), 'JWT_REFRESH_SECRET');
  }

  private toProfile(user: PublicProfileRow) {
    return {
      id: user.id,
      email: user.email,
      targetBand: user.targetBand === null ? null : Number(user.targetBand),
      currentBandEstimate:
        user.currentBandEstimate === null ? null : Number(user.currentBandEstimate),
      examDate: user.examDate?.toISOString().slice(0, 10) ?? null,
      timezone: user.timezone,
      nativeLanguage: user.nativeLanguage,
      onboardingStatus: user.onboardingStatus,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    };
  }
}
