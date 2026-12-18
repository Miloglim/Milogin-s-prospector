export interface CenterAiSession {
  baseUrl: string;
  accessToken: string;
}

let provider: (() => CenterAiSession | null) | null = null;
let renewer: (() => Promise<CenterAiSession | null>) | null = null;

export function setCenterAiSessionProvider(next: (() => CenterAiSession | null) | null): void {
  provider = next;
}

export function getCenterAiSession(): CenterAiSession | null {
  try { return provider?.() || null; }
  catch { return null; }
}

export function setCenterAiSessionRenewer(next: (() => Promise<CenterAiSession | null>) | null): void {
  renewer = next;
}

export async function renewCenterAiSession(): Promise<CenterAiSession | null> {
  if (!renewer) return null;
  try { return await renewer(); }
  catch { return null; }
}
