import type { AIProvider } from './types';

const AI_HOST_ORIGINS: Record<Exclude<AIProvider, 'none'>, string[]> = {
  gemini: ['https://generativelanguage.googleapis.com/*'],
  openai: ['https://api.openai.com/*'],
};

/**
 * Ensures host permission for the chosen AI provider (important in Firefox MV3 where
 * host_permissions are treated as optional and may require a user-gesture prompt).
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
