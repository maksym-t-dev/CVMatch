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

  it('skips chrome.permissions.request when permission is already granted', async () => {
    const contains = vi.fn().mockResolvedValue(true);
    const request = vi.fn();
    vi.stubGlobal('chrome', { permissions: { contains, request } });

    await expect(ensureAIHostPermission('gemini')).resolves.toBe(true);
    expect(contains).toHaveBeenCalledWith({
      origins: ['https://generativelanguage.googleapis.com/*'],
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('requests permission when missing and reflects user allow or deny', async () => {
    const contains = vi.fn().mockResolvedValue(false);
    const request = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    vi.stubGlobal('chrome', { permissions: { contains, request } });

    await expect(ensureAIHostPermission('gemini')).resolves.toBe(true);
    await expect(ensureAIHostPermission('openai')).resolves.toBe(false);

    expect(request).toHaveBeenNthCalledWith(1, {
      origins: ['https://generativelanguage.googleapis.com/*'],
    });
    expect(request).toHaveBeenNthCalledWith(2, {
      origins: ['https://api.openai.com/*'],
    });
  });

  it('falls back to true when chrome.permissions is unavailable', async () => {
    vi.stubGlobal('chrome', undefined);

    await expect(hasAIHostPermission('gemini')).resolves.toBe(true);
    await expect(ensureAIHostPermission('openai')).resolves.toBe(true);
  });
});
