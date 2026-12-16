import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthUser } from '../auth/auth.guard.js';

// Placeholder responses for now (real queries are the next step); the
// routes are already behind the global auth guard and scoped to the
// current user.
@Controller('reviews')
export class ReviewController {
  @Get('today')
  today(@CurrentUser() _user: AuthUser) {
    return { reviews: [] };
  }

  @Post(':id/complete')
  complete(
    @CurrentUser() _user: AuthUser,
    @Param('id') id: string,
    @Body() body: { result: 'remembered' | 'fuzzy' | 'forgot' },
  ) {
    return { id, status: 'completed', result: body.result };
  }
}
