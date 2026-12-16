import { Controller, Get } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthUser } from '../auth/auth.guard.js';
import { MemoryService } from './memory.service.js';

@Controller('memory')
export class MemoryController {
  constructor(private readonly memoryService: MemoryService) {}

  @Get('expressions')
  expressions(@CurrentUser() user: AuthUser) {
    return this.memoryService.listExpressions(user.id);
  }

  @Get('mistakes')
  mistakes(@CurrentUser() user: AuthUser) {
    return this.memoryService.listMistakes(user.id);
  }
}
