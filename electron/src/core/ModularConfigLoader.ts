import fs from 'node:fs/promises';
import path from 'node:path';
import * as electron from 'electron';
import { getAppRootDir } from './paths.ts';
import {
  sanitizeConfigForCommit,
  hasSensitiveCredentials,
  mergeConfigObjects
} from '../../../shared/security.ts';

interface ElectronAppLike {
  isPackaged?: boolean;
  getAppPath?: () => string;
  getPath?: (name: string) => string;
}

const app: ElectronAppLike = (electron as any).app || (electron as any).default?.app || {
  isPackaged: false,
  getAppPath: () => process.cwd(),
  getPath: () => process.cwd(),
};

export class ModularConfigLoader {
  private baseDir: string;
  private userConfigDir: string | null = null;

  constructor(rootDir?: string) {
    this.baseDir = path.join(rootDir || getAppRootDir(), 'config');
    if (!rootDir && app && typeof app.getPath === 'function') {
      try {
        this.userConfigDir = path.join(app.getPath('userData'), 'config');
      } catch (_) {
        this.userConfigDir = null;
      }
    }
  }

  private getLocalFilePath(targetFile: string): string {
    const parsed = path.parse(targetFile);
    return path.join(this.baseDir, `${parsed.name}.local${parsed.ext}`);
  }

  private async atomicWriteFile(filePath: string, data: unknown): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
    try {
      await fs.rename(tmp, filePath);
    } catch (_) {
      await fs.copyFile(tmp, filePath);
      await fs.unlink(tmp).catch(() => {});
    }
  }

  async readSection<T>(filename: string, defaultValue: T): Promise<T> {
    const targetFile = filename.endsWith('.json') ? filename : `${filename}.json`;

    // 1. In packaged Electron, try reading user overrides first
    if (app.isPackaged && this.userConfigDir && this.userConfigDir !== this.baseDir) {
      const userPath = path.join(this.userConfigDir, targetFile);
      try {
        const data = await fs.readFile(userPath, 'utf8');
        return JSON.parse(data) as T;
      } catch (_) {
        // User config not found or invalid; fall through to bundled default
      }
    }

    // 2. Read from baseDir (tracked template config in git or bundled app.asar/config)
    const fullBasePath = path.join(this.baseDir, targetFile);
    let baseData: any = defaultValue;
    try {
      const raw = await fs.readFile(fullBasePath, 'utf8');
      baseData = JSON.parse(raw);
    } catch (_) {
      baseData = defaultValue;
    }

    // 3. In development mode (!app.isPackaged), check for local secret override file (*.local.json)
    if (!app.isPackaged) {
      const localPath = this.getLocalFilePath(targetFile);
      let localData: any = null;
      try {
        const rawLocal = await fs.readFile(localPath, 'utf8');
        localData = JSON.parse(rawLocal);
      } catch (_) {
        localData = null;
      }

      // Auto-migration safeguard:
      // If the tracked base file accidentally has non-blank credentials, automatically migrate them
      // to localData (gitignored) and write back a sanitized template with blank credentials to base.
      if (hasSensitiveCredentials(baseData)) {
        try {
          const merged = localData ? mergeConfigObjects(baseData, localData) : baseData;
          localData = merged;
          await this.atomicWriteFile(localPath, localData);
          baseData = sanitizeConfigForCommit(baseData);
          await this.atomicWriteFile(fullBasePath, baseData);
          console.log(`[ModularConfigLoader] Migrated secrets from ${targetFile} to local config.`);
        } catch (migErr) {
          console.warn(`[ModularConfigLoader] Auto-migration error for ${targetFile}:`, migErr);
        }
      }

      if (localData && typeof localData === 'object') {
        return mergeConfigObjects(baseData, localData) as T;
      }
    }

    return baseData as T;
  }

  async writeSection(filename: string, data: unknown): Promise<void> {
    const targetFile = filename.endsWith('.json') ? filename : `${filename}.json`;

    // In packaged Electron, write to userData to respect read-only app.asar
    if (app.isPackaged && this.userConfigDir) {
      const userPath = path.join(this.userConfigDir, targetFile);
      await this.atomicWriteFile(userPath, data);
      return;
    }

    // In development mode:
    // 1. Write the full unredacted config (including private credentials/tokens) to the gitignored local file
    const localPath = this.getLocalFilePath(targetFile);
    await this.atomicWriteFile(localPath, data);

    // 2. Sanitize data so all sensitive keys (passwords, tokens, apiKeys, clientIds, secrets)
    // are blanked ("" or null), preserving non-sensitive application settings, options and structures
    const sanitized = sanitizeConfigForCommit(data);

    // 3. Write sanitized template to the tracked base configuration file
    const basePath = path.join(this.baseDir, targetFile);
    await this.atomicWriteFile(basePath, sanitized);
  }

  async loadAll() {
    return {
      app: await this.readSection('app.json', {}),
      models: await this.readSection('models.json', []),
      voices: await this.readSection('voices.json', []),
      avatars: await this.readSection('avatars.json', []),
      prompts: await this.readSection('prompts.json', {}),
      spotify: await this.readSection('spotify.json', {})
    };
  }
}

export const modularConfigLoader = new ModularConfigLoader();


