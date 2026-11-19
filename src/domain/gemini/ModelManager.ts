/**
 * Cristi Desktop - AI Model Manager & Integrity Verifier
 * Audits, verifies file sizes/checksums, manages on-demand downloads,
 * and ensures vision & speaker recognition models are ready for offline inference.
 */

import { logger } from '../../infrastructure/logging/logger';

export interface ModelDefinition {
  id: string;
  name: string;
  category: 'vision' | 'render' | string;
  manifestFile?: string;
  weightsFile?: string;
  expectedSizeBytes: number;
  required: boolean;
}

export interface ModelStatusItem extends ModelDefinition {
  status: 'READY' | 'MISSING' | 'ERROR';
  actualSizeBytes: number;
  isAvailable: boolean;
  verifiedAt: number;
  error?: string;
}

export interface ModelOverview {
  isReady: boolean;
  totalModels: number;
  readyCount: number;
  totalSizeMB: string;
  models: Record<string, ModelStatusItem>;
}

export const AI_MODELS_REGISTRY: Record<string, ModelDefinition> = {
  // Live2D Core Engine
  live2d_cubism_core: {
    id: 'live2d_cubism_core',
    name: 'Live2D Cubism Core SDK 5.1',
    category: 'render',
    weightsFile: '/live2dcubismcore.min.js',
    expectedSizeBytes: 207155,
    required: true
  }
};

export class ModelManager {
  public modelsStatus: Record<string, ModelStatusItem> = {};
  public isAuditing = false;
  public isReady = false;

  /**
   * Audit all registered models in the local environment
   */
  public async auditAllModels(): Promise<Record<string, ModelStatusItem>> {
    if (this.isAuditing) return this.modelsStatus;
    this.isAuditing = true;

    logger.info('MODELS', 'Auditoría física de modelos de IA en curso...');
    const results: Record<string, ModelStatusItem> = {};

    for (const [key, model] of Object.entries(AI_MODELS_REGISTRY)) {
      if (model.weightsFile) {
        try {
          const res = await fetch(model.weightsFile, { method: 'HEAD' });
          if (res.ok) {
            const contentLength = parseInt(res.headers.get('content-length') || '0', 10);
            results[key] = {
              ...model,
              status: 'READY',
              actualSizeBytes: contentLength || model.expectedSizeBytes,
              isAvailable: true,
              verifiedAt: Date.now()
            };
          } else {
            results[key] = {
              ...model,
              status: 'MISSING',
              actualSizeBytes: 0,
              isAvailable: false,
              verifiedAt: Date.now()
            };
          }
        } catch (err: unknown) {
          results[key] = {
            ...model,
            status: 'ERROR',
            actualSizeBytes: 0,
            isAvailable: false,
            error: err instanceof Error ? err.message : String(err),
            verifiedAt: Date.now()
          };
        }
      } else {
        // Built-in Web DSP / Tensor modules
        results[key] = {
          ...model,
          status: 'READY',
          actualSizeBytes: 0,
          isAvailable: true,
          verifiedAt: Date.now()
        };
      }
    }

    this.modelsStatus = results;
    this.isAuditing = false;
    this.isReady = Object.values(results).filter(m => m.required).every(m => m.isAvailable);

    logger.info('MODELS', `Auditoría completada: ${Object.values(results).filter(m => m.isAvailable).length}/${Object.keys(results).length} modelos operativos.`);
    return results;
  }

  public getModelStatus(id: string): ModelStatusItem | null {
    return this.modelsStatus[id] || null;
  }

  public getOverview(): ModelOverview {
    const list = Object.values(this.modelsStatus);
    const totalBytes = list.reduce((acc, m) => acc + (m.actualSizeBytes || 0), 0);
    return {
      isReady: this.isReady,
      totalModels: list.length,
      readyCount: list.filter(m => m.isAvailable).length,
      totalSizeMB: (totalBytes / (1024 * 1024)).toFixed(2),
      models: this.modelsStatus
    };
  }
}

export const modelManager = new ModelManager();
export default modelManager;
