import { stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { net, protocol, session, shell, type WebContents } from 'electron';

export const APP_SCHEME = 'app';
export const APP_HOST = 'acme';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

/**
 * Content Security Policy for the renderer. Production allows only the app's
 * own files. Development adds what Vite's hot reload needs (an inline React
 * Refresh preamble and a WebSocket), and nothing else.
 */
export function contentSecurityPolicy(devServerUrl?: string): string {
  const dev = devServerUrl ? new URL(devServerUrl) : undefined;
  const wsProtocol = dev?.protocol === 'https:' ? 'wss:' : 'ws:';

  return [
    "default-src 'self'",
    dev ? `script-src 'self' 'unsafe-inline' ${dev.origin}` : "script-src 'self'",
    // Radix positions popovers with inline style attributes.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    dev ? `connect-src 'self' ${dev.origin} ${wsProtocol}//${dev.host}` : "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Must run before the app is ready. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

/**
 * Builds the `app://acme/` protocol handler. Requests can't escape the
 * renderer folder, unknown paths fall back to index.html, and every response
 * carries the CSP and hardening headers.
 */
export function createRendererHandler(
  rendererDir: string,
  fetchFile: (url: string) => Promise<Response> = (url) => net.fetch(url),
): (request: Request) => Promise<Response> {
  const root = resolve(rendererDir);
  const csp = contentSecurityPolicy();

  return async (request: Request): Promise<Response> => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return new Response('Bad request', { status: 400 });
    }

    if (url.host !== APP_HOST) {
      return new Response('Not found', { status: 404 });
    }

    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return new Response('Bad request', { status: 400 });
    }

    if (pathname.includes('\0')) {
      return new Response('Bad request', { status: 400 });
    }

    const requested = resolve(root, `.${pathname}`);
    const rel = relative(root, requested);
    const insideRoot = requested === root || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
    if (!insideRoot) {
      return new Response('Forbidden', { status: 403 });
    }

    let isFile = false;
    if (requested !== root) {
      try {
        isFile = (await stat(requested)).isFile();
      } catch {
        isFile = false;
      }
    }

    const target = isFile ? requested : resolve(root, 'index.html');
    if (!isFile) {
      try {
        if (!(await stat(target)).isFile()) {
          return new Response('Not found', { status: 404 });
        }
      } catch {
        return new Response('Not found', { status: 404 });
      }
    }

    let response: Response;
    try {
      response = await fetchFile(pathToFileURL(target).toString());
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? (error as { code?: unknown }).code : undefined;
      const message = error instanceof Error ? error.message : '';
      if (code === 'ENOENT' || message.includes('ERR_FILE_NOT_FOUND')) {
        return new Response('Not found', { status: 404 });
      }
      return new Response('Internal error', { status: 500 });
    }

    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', csp);
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    return new Response(response.body, { status: response.status, headers });
  };
}

/**
 * Serves the built renderer from `app://acme/`. Requests can't escape the
 * renderer folder, unknown paths fall back to index.html, and every response
 * carries the CSP and hardening headers.
 */
export function serveRenderer(rendererDir: string): void {
  protocol.handle(APP_SCHEME, createRendererHandler(rendererDir));
}

/** In development the page comes from Vite, so the CSP is added as a header here. */
export function applyDevCsp(devServerUrl: string): void {
  const devOrigin = new URL(devServerUrl).origin;
  const csp = contentSecurityPolicy(devServerUrl);
  session.defaultSession.webRequest.onHeadersReceived({ urls: [`${devOrigin}/*`] }, (details, callback) => {
    const responseHeaders: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(details.responseHeaders ?? {})) {
      if (key.toLowerCase() !== 'content-security-policy') {
        responseHeaders[key] = value;
      }
    }
    responseHeaders['Content-Security-Policy'] = [csp];
    callback({ responseHeaders });
  });
}

/** Whether a URL belongs to the app itself (production protocol or dev server). */
export function createTrustedUrlCheck(devServerUrl?: string): (url: string) => boolean {
  const devOrigin = devServerUrl ? new URL(devServerUrl).origin : undefined;
  return (url) => {
    try {
      const parsed = new URL(url);
      // Custom schemes have an opaque origin ("null"), so compare scheme and host.
      const isApp = parsed.protocol === `${APP_SCHEME}:` && parsed.host === APP_HOST;
      return isApp || (devOrigin !== undefined && parsed.origin === devOrigin);
    } catch {
      return false;
    }
  };
}

/** The renderer never needs camera, microphone, location or notifications prompts. */
export function denyAllPermissions(): void {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

/**
 * Keeps the window on the app: in-page navigation elsewhere is blocked,
 * and links that open a new window go to the system browser instead
 * (https only).
 */
export function lockNavigation(contents: WebContents, isTrustedUrl: (url: string) => boolean): void {
  contents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url)) {
      event.preventDefault();
    }
  });

  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  contents.on('will-attach-webview', (event) => event.preventDefault());
}
