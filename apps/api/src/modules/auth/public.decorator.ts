import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

/** Mark a route as reachable without a bearer token (health, register, login, refresh). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
