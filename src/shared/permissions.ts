import type { AIProvider } from './types';

const AI_HOST_ORIGINS: Record<Exclude<AIProvider, 'none'>, string[]> = {
  gemini: ['https://generativelanguage.googleapis.com/*'],
  openai: ['https://api.openai.com/*'],
};

/**
 * Checks whether host permission for the chosen AI provider is currently granted.
 */
export async function hasAIHostPermission(provider: AIProvider): Promise<boolean> {
  if (provider === 'none') return true;
  if (typeof chrome === 'undefined' || !chrome.permissions?.contains) {
    return true;
  }

  const origins = AI_HOST_ORIGINS[provider];
  try {
    return await chrome.permissions.contains({ origins });
  } catch {
    return true;
  }
}

/**
 * Ensures host permission for the chosen AI provider. AI provider origins are declared in
 * `optional_host_permissions` in both Chrome and Firefox MV3 and are requested on user gesture.
 */
export async function ensureAIHostPermission(provider: AIProvider): Promise<boolean> {
  if (provider === 'none') return true;
  if (
    typeof chrome === 'undefined' ||
    !chrome.permissions?.contains ||
    !chrome.permissions?.request
  ) {
    return true;
  }

  const origins = AI_HOST_ORIGINS[provider];
  try {
    const alreadyGranted = await chrome.permissions.contains({ origins });
    if (alreadyGranted) {
      return true;
    }
    return await chrome.permissions.request({ origins });
  } catch {
    return true;
  }
}
