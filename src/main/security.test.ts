import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

const { handleMock, fetchMock, onHeadersReceivedMock } = vi.hoisted(() => ({
  handleMock: vi.fn(),
  fetchMock: vi.fn(),
  onHeadersReceivedMock: vi.fn(),
}));

vi.mock('electron', () => ({
  net: { fetch: fetchMock },
  protocol: { handle: handleMock, registerSchemesAsPrivileged: vi.fn() },
  session: { defaultSession: { webRequest: { onHeadersReceived: onHeadersReceivedMock } } },
  shell: { openExternal: vi.fn() },
}));

import { APP_ORIGIN, APP_SCHEME, applyDevCsp, contentSecurityPolicy, serveRenderer } from './security';

const tempDirs: string[] = [];

function setupRendererDir(withIndex = true): {
  dir: string;
  handler: (request: Request) => Promise<Response>;
} {
  handleMock.mockReset();
  fetchMock.mockReset();

  const dir = mkdtempSync(join(tmpdir(), 'acme-security-test-'));
  tempDirs.push(dir);

  if (withIndex) {
    writeFileSync(join(dir, 'index.html'), '<html><body>index</body></html>');
  }
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log("ok");');
  writeFileSync(join(dir, '..foo'), 'dotdotfoo');

  fetchMock.mockImplementation(async (url: string) => {
    const content = await readFile(fileURLToPath(url), 'utf8');
    return new Response(content, { status: 200 });
  });

  serveRenderer(dir);
  expect(handleMock).toHaveBeenCalledWith(APP_SCHEME, expect.any(Function));
  const handler = handleMock.mock.calls[0]?.[1] as (request: Request) => Promise<Response>;
  return { dir, handler };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('serveRenderer', () => {
  it('serves static files and index.html with CSP and hardening headers', async () => {
    const { handler } = setupRendererDir();

    const indexRes = await handler(new Request(`${APP_ORIGIN}/`));
    expect(indexRes.status).toBe(200);
    expect(await indexRes.text()).toContain('index');
    expect(indexRes.headers.get('Content-Security-Policy')).toContain("default-src 'self'");
    expect(indexRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(indexRes.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');

    const assetRes = await handler(new Request(`${APP_ORIGIN}/assets/app.js`));
    expect(assetRes.status).toBe(200);
    expect(await assetRes.text()).toBe('console.log("ok");');
  });

  it('falls back to index.html for dotted SPA routes like /notes/v1.0', async () => {
    const { handler } = setupRendererDir();

    const res = await handler(new Request(`${APP_ORIGIN}/notes/v1.0`));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('index');
  });

  it('allows ..foo paths inside root while blocking path traversal', async () => {
    const { dir, handler } = setupRendererDir();
    writeFileSync(join(dir, '..', 'secret'), 'top-secret');

    const dotdotFoo = await handler(new Request(`${APP_ORIGIN}/..foo`));
    expect(dotdotFoo.status).toBe(200);
    expect(await dotdotFoo.text()).toBe('dotdotfoo');

    // Encoded slashes/backslashes bypass URL path normalization and are blocked after decodeURIComponent.
    for (const badPath of ['/..%2fsecret', '/%2e%2e%2fsecret', '/assets/%2e%2e%2f%2e%2e%2fsecret']) {
      const res = await handler({ url: `${APP_ORIGIN}${badPath}` } as Request);
      expect(res.status).toBe(403);
    }

    // Standard slash dot-segments are normalized at the origin root by URL parsing and never escape root.
    for (const normalizedPath of ['/../secret', '/%2e%2e/secret']) {
      const res = await handler({ url: `${APP_ORIGIN}${normalizedPath}` } as Request);
      expect(res.status).toBe(200);
      expect(await res.text()).not.toContain('top-secret');
    }
  });

  it('returns 400 on malformed percent-encoding', async () => {
    const { handler } = setupRendererDir();

    const res = await handler({ url: `${APP_ORIGIN}/%E0%A4%A` } as Request);
    expect(res.status).toBe(400);
  });

  it('returns 404 when index.html is missing and 500 when net.fetch fails', async () => {
    const missing = setupRendererDir(false);
    const missingRes = await missing.handler(new Request(`${APP_ORIGIN}/notes/v1.0`));
    expect(missingRes.status).toBe(404);

    const broken = setupRendererDir(true);
    fetchMock.mockRejectedValueOnce(new Error('disk error'));
    const errorRes = await broken.handler(new Request(`${APP_ORIGIN}/`));
    expect(errorRes.status).toBe(500);
  });
});

describe('applyDevCsp', () => {
  it('derives ws: vs wss: from the dev server protocol', () => {
    expect(contentSecurityPolicy('http://localhost:5173')).toContain(
      "connect-src 'self' http://localhost:5173 ws://localhost:5173",
    );
    expect(contentSecurityPolicy('https://localhost:5173')).toContain(
      "connect-src 'self' https://localhost:5173 wss://localhost:5173",
    );
  });

  it('scopes headers hook to dev origin and deduplicates case-insensitive CSP headers', () => {
    onHeadersReceivedMock.mockReset();
    applyDevCsp('http://localhost:5173/nested');

    expect(onHeadersReceivedMock).toHaveBeenCalledWith({ urls: ['http://localhost:5173/*'] }, expect.any(Function));

    const listener = onHeadersReceivedMock.mock.calls[0]?.[1] as (
      details: { responseHeaders?: Record<string, string[]> },
      callback: (response: { responseHeaders: Record<string, string[]> }) => void,
    ) => void;
    const callback = vi.fn();

    listener(
      {
        responseHeaders: {
          'content-security-policy': ["default-src 'unsafe-inline'"],
          'X-Custom': ['ok'],
        },
      },
      callback,
    );

    expect(callback).toHaveBeenCalledWith({
      responseHeaders: {
        'X-Custom': ['ok'],
        'Content-Security-Policy': [contentSecurityPolicy('http://localhost:5173')],
      },
    });
  });
});
