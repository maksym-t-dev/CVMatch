import type { AIProvider } from './types';

const AI_HOST_ORIGINS: Record<Exclude<AIProvider, 'none'>, string[]> = {
  gemini: ['https://generativelanguage.googleapis.com/*'],
  openai: ['https://api.openai.com/*'],
};

function getPermissionsApi(): typeof chrome.permissions | undefined {
  const browserApi = (globalThis as { browser?: { permissions?: typeof chrome.permissions } })
    .browser?.permissions;
  if (browserApi) {
    return browserApi;
  }
  return typeof chrome !== 'undefined' ? chrome.permissions : undefined;
}

/**
 * Checks whether host permission for the chosen AI provider is currently granted.
 */
export async function hasAIHostPermission(provider: AIProvider): Promise<boolean> {
  if (provider === 'none') return true;
  const permissionsApi = getPermissionsApi();
  if (!permissionsApi?.contains) {
    return true;
  }

  const origins = AI_HOST_ORIGINS[provider];
  try {
    return Boolean(await permissionsApi.contains({ origins }));
  } catch {
    return false;
  }
}

/**
 * Ensures host permission for the chosen AI provider. AI provider origins are declared in
 * `optional_host_permissions` in both Chrome and Firefox MV3 and are requested on user gesture.
 * Calls `permissions.request` directly without awaiting `contains` first so Firefox MV3 retains
 * the synchronous user-input handler context.
 */
export async function ensureAIHostPermission(provider: AIProvider): Promise<boolean> {
  if (provider === 'none') return true;
  const permissionsApi = getPermissionsApi();
  if (!permissionsApi?.request) {
    return true;
  }

  const origins = AI_HOST_ORIGINS[provider];
  try {
    return Boolean(await permissionsApi.request({ origins }));
  } catch {
    return hasAIHostPermission(provider);
  }
}
