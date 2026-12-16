import { NextResponse, type NextRequest } from 'next/server';

// Pages behind auth: without a token cookie, send the user to /login.
// (Token validity is enforced by the API; a stale cookie gets a 401
// there and the page/API client bounces back here.)
export function middleware(request: NextRequest) {
  if (!request.cookies.has('sos_token')) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = '';
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/', '/practice/:path*', '/review', '/memory', '/dashboard'],
};
