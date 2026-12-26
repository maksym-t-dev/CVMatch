import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureAIHostPermission, hasAIHostPermission } from './permissions';

describe('AI host permissions', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns true for provider "none" without querying chrome.permissions', async () => {
    const contains = vi.fn();
    const request = vi.fn();
    vi.stubGlobal('chrome', { permissions: { contains, request } });

    await expect(hasAIHostPermission('none')).resolves.toBe(true);
    await expect(ensureAIHostPermission('none')).resolves.toBe(true);
    expect(contains).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('checks exact origin via chrome.permissions.contains for gemini and openai', async () => {
    const contains = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    vi.stubGlobal('chrome', { permissions: { contains, request: vi.fn() } });

    await expect(hasAIHostPermission('gemini')).resolves.toBe(true);
    await expect(hasAIHostPermission('openai')).resolves.toBe(false);

    expect(contains).toHaveBeenNthCalledWith(1, {
      origins: ['https://generativelanguage.googleapis.com/*'],
    });
    expect(contains).toHaveBeenNthCalledWith(2, {
      origins: ['https://api.openai.com/*'],
    });
  });

  it('returns false when chrome.permissions.contains throws', async () => {
    const contains = vi.fn().mockRejectedValue(new Error('permission check failed'));
    vi.stubGlobal('chrome', { permissions: { contains, request: vi.fn() } });

    await expect(hasAIHostPermission('gemini')).resolves.toBe(false);
  });

  it('calls chrome.permissions.request directly without calling contains first', async () => {
    const contains = vi.fn();
    const request = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    vi.stubGlobal('chrome', { permissions: { contains, request } });

    await expect(ensureAIHostPermission('gemini')).resolves.toBe(true);
    await expect(ensureAIHostPermission('openai')).resolves.toBe(false);

    expect(contains).not.toHaveBeenCalled();
    expect(request).toHaveBeenNthCalledWith(1, {
      origins: ['https://generativelanguage.googleapis.com/*'],
    });
    expect(request).toHaveBeenNthCalledWith(2, {
      origins: ['https://api.openai.com/*'],
    });
  });

  it('falls back to contains when permissions.request throws and never fakes granted access', async () => {
    const contains = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const request = vi
      .fn()
      .mockRejectedValue(new Error('permissions.request may only be called from a user input handler'));
    vi.stubGlobal('chrome', { permissions: { contains, request } });

    await expect(ensureAIHostPermission('gemini')).resolves.toBe(false);
    await expect(ensureAIHostPermission('openai')).resolves.toBe(true);
    expect(contains).toHaveBeenCalledTimes(2);
  });

  it('prefers browser.permissions when present (Firefox WebExtension API)', async () => {
    const browserContains = vi.fn().mockResolvedValue(true);
    const browserRequest = vi.fn().mockResolvedValue(true);
    const chromeContains = vi.fn();
    const chromeRequest = vi.fn();

    vi.stubGlobal('browser', { permissions: { contains: browserContains, request: browserRequest } });
    vi.stubGlobal('chrome', { permissions: { contains: chromeContains, request: chromeRequest } });

    await expect(hasAIHostPermission('gemini')).resolves.toBe(true);
    await expect(ensureAIHostPermission('openai')).resolves.toBe(true);

    expect(browserContains).toHaveBeenCalledWith({
      origins: ['https://generativelanguage.googleapis.com/*'],
    });
    expect(browserRequest).toHaveBeenCalledWith({
      origins: ['https://api.openai.com/*'],
    });
    expect(chromeContains).not.toHaveBeenCalled();
    expect(chromeRequest).not.toHaveBeenCalled();
  });

  it('fails closed (returns false) when permissions API is unavailable', async () => {
    vi.stubGlobal('browser', undefined);
    vi.stubGlobal('chrome', undefined);

    await expect(hasAIHostPermission('gemini')).resolves.toBe(false);
    await expect(ensureAIHostPermission('openai')).resolves.toBe(false);
  });

  it('returns false for unknown or prototype provider names', async () => {
    const contains = vi.fn().mockResolvedValue(true);
    const request = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('chrome', { permissions: { contains, request } });

    await expect(hasAIHostPermission('toString' as never)).resolves.toBe(false);
    await expect(hasAIHostPermission('__proto__' as never)).resolves.toBe(false);
    await expect(ensureAIHostPermission('toString' as never)).resolves.toBe(false);
    await expect(ensureAIHostPermission('__proto__' as never)).resolves.toBe(false);
    expect(contains).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
});
