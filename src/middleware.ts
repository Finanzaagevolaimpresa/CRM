import { NextResponse, type NextRequest } from 'next/server';
import { internalSessionMode, isCanonicalRegistrySessionCookie, verifySessionCookie } from '@/lib/session';

const publicPaths = ['/login', '/logo-fai.png'];
const cookieName = process.env.AUTH_COOKIE_NAME ?? 'fai_crm_session';

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === '/_next/image') {
    return new NextResponse(null, { status: 404 });
  }
  // Exact public opt-out surface; its own runtime remains default-off and
  // exposes no CRM session, navigation or record. Descendants stay private.
  if (pathname === '/preferenze-email' || pathname === '/preferenze-email/') return NextResponse.next();
  // Exact recipient surface: no internal CRM session is issued here. The route
  // independently checks the invitation, recipient, version and simulation gate.
  if (pathname === '/contract-signing' && (request.method === 'GET' || request.method === 'POST')) return NextResponse.next();
  // This exact Calendar return first commits a resource-free document. Its
  // same-origin POST independently requires the original active pilot session.
  // The general session cookie remains Strict; descendants stay private.
  if (pathname === '/settings/integrations/google-calendar/callback'
    && (request.method === 'GET' || request.method === 'POST')) return NextResponse.next();
  if (publicPaths.some((p) => pathname.startsWith(p)) || pathname.startsWith('/_next')) {
    return NextResponse.next();
  }

  const token = request.cookies.get(cookieName)?.value;
  let accepted = false;
  try {
    const mode = internalSessionMode();
    accepted = mode === 'legacy' ? Boolean(await verifySessionCookie(token)) : isCanonicalRegistrySessionCookie(token);
  } catch { accepted = false; }
  if (!accepted) return NextResponse.redirect(new URL('/login', request.url));

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/_next/image',
    '/((?!api|_next/static|_next/image|favicon.ico).*)',
  ],
};
