import { Body, Controller, Get, Patch, Post } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { CurrentUser } from './current-user.decorator.js';
import { Public } from './public.decorator.js';
import type { AuthUser } from './auth.guard.js';

@Controller()
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('auth/register')
  register(@Body() body: unknown) {
    return this.authService.register(body);
  }

  @Public()
  @Post('auth/login')
  login(@Body() body: unknown) {
    return this.authService.login(body);
  }

  @Public()
  @Post('auth/refresh')
  refresh(@Body() body: unknown) {
    return this.authService.refresh(body);
  }

  @Post('auth/logout')
  logout() {
    // Stateless JWTs: the client discards its tokens; nothing to revoke
    // server-side in the MVP.
    return { ok: true };
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.authService.getProfile(user.id);
  }

  @Patch('me')
  updateMe(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.authService.updateProfile(user.id, body);
  }
}
