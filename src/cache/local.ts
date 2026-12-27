export type SupportedLanguage = "cpp20" | "python3";

export interface L1ArtifactMetadata {
  problemId: string;
  promptVersion: string;
  expiresAt: number;
}

export interface StorageAreaLike {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

const KEYS = {
  CLIENT_ID: "snag:clientId",
  LANGUAGE: "snag:lang",
  BYOK_KEY: "snag:byokKey",
  DRAFT_PREFIX: "snag:draft:",
  META_PREFIX: "snag:meta:",
} as const;

function getDefaultStorage(): StorageAreaLike {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    return chrome.storage.local;
  }
  throw new Error("chrome.storage.local is unavailable in this environment.");
}

function generateUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    const v = ch === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export class LocalCache {
  private readonly storage: StorageAreaLike;

  constructor(storage?: StorageAreaLike) {
    this.storage = storage ?? getDefaultStorage();
  }

  async getOrCreateClientId(): Promise<string> {
    const data = await this.storage.get(KEYS.CLIENT_ID);
    const existing = data[KEYS.CLIENT_ID];
    if (typeof existing === "string" && existing.length > 0) {
      return existing;
    }
    const created = generateUuid();
    await this.storage.set({ [KEYS.CLIENT_ID]: created });
    return created;
  }

  async getPreferredLanguage(): Promise<SupportedLanguage> {
    const data = await this.storage.get(KEYS.LANGUAGE);
    const lang = data[KEYS.LANGUAGE];
    return lang === "python3" ? "python3" : "cpp20";
  }

  async setPreferredLanguage(lang: SupportedLanguage): Promise<void> {
    await this.storage.set({ [KEYS.LANGUAGE]: lang });
  }

  async getByokKey(): Promise<string | null> {
    const data = await this.storage.get(KEYS.BYOK_KEY);
    const key = data[KEYS.BYOK_KEY];
    return typeof key === "string" && key.trim().length > 0 ? key.trim() : null;
  }

  async setByokKey(key: string): Promise<void> {
    const trimmed = key.trim();
    if (!trimmed) {
      await this.storage.remove(KEYS.BYOK_KEY);
      return;
    }
    await this.storage.set({ [KEYS.BYOK_KEY]: trimmed });
  }

  async clearByokKey(): Promise<void> {
    await this.storage.remove(KEYS.BYOK_KEY);
  }

  async getCodeDraft(problemId: string): Promise<string | null> {
    const key = `${KEYS.DRAFT_PREFIX}${problemId}`;
    const data = await this.storage.get(key);
    const draft = data[key];
    return typeof draft === "string" ? draft : null;
  }

  async setCodeDraft(problemId: string, source: string): Promise<void> {
    const key = `${KEYS.DRAFT_PREFIX}${problemId}`;
    await this.storage.set({ [key]: source });
  }

  async getArtifactMeta(
    problemId: string,
    expectedPromptVersion: string,
    now = Date.now(),
  ): Promise<L1ArtifactMetadata | null> {
    const key = `${KEYS.META_PREFIX}${problemId}`;
    const data = await this.storage.get(key);
    const raw = data[key] as Partial<L1ArtifactMetadata> | undefined;
    if (
      !raw ||
      raw.problemId !== problemId ||
      raw.promptVersion !== expectedPromptVersion ||
      typeof raw.expiresAt !== "number" ||
      raw.expiresAt <= now
    ) {
      if (raw) {
        await this.storage.remove(key);
      }
      return null;
    }
    return {
      problemId: raw.problemId,
      promptVersion: raw.promptVersion,
      expiresAt: raw.expiresAt,
    };
  }

  async setArtifactMeta(meta: L1ArtifactMetadata): Promise<void> {
    const key = `${KEYS.META_PREFIX}${meta.problemId}`;
    await this.storage.set({ [key]: meta });
  }
}