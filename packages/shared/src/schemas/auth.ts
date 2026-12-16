import { z } from 'zod';
import { isoDateSchema } from './common.js';

export const registerRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
});

export const loginRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(128),
});

export const refreshRequestSchema = z.object({
  refreshToken: z.string().min(1),
});

export const updateProfileRequestSchema = z.object({
  targetBand: z.number().min(0).max(9).optional(),
  examDate: isoDateSchema.nullable().optional(),
  timezone: z.string().min(1).max(64).optional(),
  nativeLanguage: z.string().max(64).nullable().optional(),
});

export type RegisterRequest = z.infer<typeof registerRequestSchema>;
export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type RefreshRequest = z.infer<typeof refreshRequestSchema>;
export type UpdateProfileRequest = z.infer<typeof updateProfileRequestSchema>;
