import { Controller, Get } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthUser } from '../auth/auth.guard.js';

// Placeholder responses for now (real queries are the next step); the
// routes are already behind the global auth guard and scoped to the
// current user.
@Controller('memory')
export class MemoryController {
  @Get('expressions')
  expressions(@CurrentUser() _user: AuthUser) {
    return { expressions: [] };
  }

  @Get('mistakes')
  mistakes(@CurrentUser() _user: AuthUser) {
    return { mistakes: [] };
  }
}
