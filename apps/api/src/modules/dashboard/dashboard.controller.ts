import { Controller, Get } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthUser } from '../auth/auth.guard.js';

// Placeholder responses for now (real queries are the next step); the
// routes are already behind the global auth guard and scoped to the
// current user.
@Controller('dashboard')
export class DashboardController {
  @Get('summary')
  summary(@CurrentUser() _user: AuthUser) {
    return {
      streakDays: 0,
      recentBand: null,
      weakTopics: [],
      dueReviews: 0,
    };
  }

  @Get('progress')
  progress(@CurrentUser() _user: AuthUser) {
    return { points: [] };
  }
}
