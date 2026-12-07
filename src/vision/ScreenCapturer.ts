import { execFile } from 'child_process';
import path from 'path';
import fs from 'fs';
import { logger } from '../logging/Logger.js';

export class ScreenCapturer {
  private static binaryPath = path.resolve(process.cwd(), 'native/bin/CristiScreenCapturer.exe');

  public static async captureScreenBase64(): Promise<string> {
    const startTime = Date.now();
    return new Promise((resolve, reject) => {
      if (!fs.existsSync(this.binaryPath)) {
        const err = new Error(`Binario no encontrado: ${this.binaryPath}. Ejecuta 'pnpm run setup' primero.`);
        logger.error('VISION', 'Fallo al localizar binario de captura', err);
        return reject(err);
      }

      execFile(this.binaryPath, ['--once'], { maxBuffer: 10 * 1024 * 1024 }, (error, stdout) => {
        const durationMs = Date.now() - startTime;
        if (error) {
          logger.error('VISION', `Error al ejecutar captura tras ${durationMs}ms`, error);
          return reject(error);
        }
        const base64 = (stdout || '').trim();
        if (!base64) {
          const err = new Error('La captura devolvió datos vacíos.');
          logger.error('VISION', 'Captura vacía', err);
          return reject(err);
        }
        const sizeKb = Math.round(base64.length / 1024);
        logger.info('VISION', `Captura de pantalla bajo demanda completada en ${durationMs}ms (${sizeKb} KB)`);
        resolve(base64);
      });
    });
  }
}
