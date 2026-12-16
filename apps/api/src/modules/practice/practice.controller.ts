import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthUser } from '../auth/auth.guard.js';
import { PracticeService } from './practice.service.js';

@Controller('practice')
export class PracticeController {
  constructor(private readonly practiceService: PracticeService) {}

  @Get('today')
  today(@CurrentUser() user: AuthUser) {
    return this.practiceService.getTodayPractice(user.id);
  }

  @Post('sessions')
  createSession(@CurrentUser() user: AuthUser, @Body() body: { questionId: string }) {
    return this.practiceService.createSession(user.id, body.questionId);
  }

  @Post('sessions/:id/upload-url')
  createUploadUrl(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.practiceService.createUploadUrl(user.id, id);
  }

  @Post('sessions/:id/audio/complete')
  completeAudio(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.practiceService.completeAudio(user.id, id, body);
  }

  @Get('sessions/:id')
  getSession(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.practiceService.getSession(user.id, id);
  }

  @Patch('sessions/:id/transcript')
  confirmTranscript(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.practiceService.confirmTranscript(user.id, id, body);
  }

  @Post('sessions/:id/assess')
  assess(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.practiceService.enqueueAssessment(user.id, id);
  }
}
