import type { IToolHandler, ToolExecutionContext, GeminiFunctionDeclaration } from './IToolHandler';
import type { GeminiLiveToolCall, GeminiLiveToolResponse } from '@/types/gemini.types';
// @ts-ignore
import { toolExecutionLogger } from './ToolExecutionLogger.ts';
// @ts-ignore
import { toolExecutionVerifier } from './ToolExecutionVerifier.ts';

let logger: any = {
  info: (tag: string, msg: string, ...args: any[]) => {
    if (typeof console !== 'undefined') console.info?.(`[${tag}] ${msg}`, ...args);
  },
  warn: (tag: string, msg: string, ...args: any[]) => {
    if (typeof console !== 'undefined') console.warn?.(`[${tag}] ${msg}`, ...args);
  },
  error: (tag: string, msg: string, ...args: any[]) => {
    if (typeof console !== 'undefined') console.error?.(`[${tag}] ${msg}`, ...args);
  }
};

if (typeof globalThis !== 'undefined') {
  if ((globalThis as any).__cristiLogger) logger = (globalThis as any).__cristiLogger;
}

try {
  import('../../infrastructure/logging/logger.js')
    .then(mod => {
      if (mod?.logger) logger = mod.logger;
    })
    .catch(() => {});
} catch (_) {}

export class ToolRegistry {
  private readonly handlers = new Map<string, IToolHandler>();

  /**
   * Registra un nuevo manejador de herramienta (Command Pattern).
   */
  register(handler: IToolHandler): this {
    if (!handler || !handler.name) {
      throw new Error('ToolRegistry.register: El manejador debe tener un nombre válido.');
    }
    this.handlers.set(handler.name, handler);
    return this;
  }

  /**
   * Registra múltiples manejadores de herramientas a la vez.
   */
  registerMany(handlers: IToolHandler[]): this {
    if (Array.isArray(handlers)) {
      for (const handler of handlers) {
        this.register(handler);
      }
    }
    return this;
  }

  /**
   * Desregistra una herramienta por su nombre.
   */
  unregister(name: string): boolean {
    return this.handlers.delete(name);
  }

  /**
   * Obtiene el manejador de una herramienta por su nombre o alias federado.
   */
  get(name: string): IToolHandler | undefined {
    return this.handlers.get(name);
  }

  /**
   * Verifica si una herramienta está registrada.
   */
  has(name: string): boolean {
    return this.handlers.has(name);
  }

  /**
   * Retorna la lista completa de manejadores registrados.
   */
  getAllHandlers(): IToolHandler[] {
    return Array.from(this.handlers.values());
  }

  /**
   * Retorna todas las declaraciones de esquema para la API de Gemini Live.
   */
  getAllDeclarations(): GeminiFunctionDeclaration[] {
    return Array.from(this.handlers.values()).map(h => h.declaration);
  }

  /**
   * Retorna la cantidad total de herramientas registradas.
   */
  getToolsCount(): number {
    return this.handlers.size;
  }

  /**
   * Ejecuta una sola herramienta por nombre con aislamiento de fallos y trazabilidad profunda.
   */
  async executeTool(
    name: string,
    args: Record<string, any> = {},
    context: ToolExecutionContext = {},
    callId?: string
  ): Promise<any> {
    const loggedId = toolExecutionLogger.start(name || 'unknown', args, callId);

    if (!name || typeof name !== 'string') {
      const errPayload = { status: 'error', message: 'Nombre de herramienta inválido.' };
      toolExecutionLogger.finishError(loggedId, 'Nombre de herramienta inválido.', errPayload);
      return errPayload;
    }

    if (context?.signal?.aborted) {
      const cancelPayload = { status: 'cancelled', message: 'Ejecución de herramienta cancelada.', cancelled: true };
      toolExecutionLogger.finishCancelled(loggedId, 'Ejecución de herramienta cancelada por señal de aborto.');
      return cancelPayload;
    }

    const targetHandler = this.get(name);

    if (targetHandler) {
      try {
        const result = await targetHandler.execute(args, context);

        if (context?.signal?.aborted) {
          const cancelPayload = { status: 'cancelled', message: 'Ejecución de herramienta cancelada.', cancelled: true };
          toolExecutionLogger.finishCancelled(loggedId, 'Ejecución de herramienta cancelada por señal de aborto.');
          return cancelPayload;
        }

        if (result && typeof result === 'object') {
          if (result.status === 'cancelled' || result.cancelled === true) {
            toolExecutionLogger.finishCancelled(loggedId, result.message || 'Ejecución cancelada.');
            return result;
          }
          if (result.status === 'error' || Boolean(result.error)) {
            const errDetail = result.error || result.message || 'Error en ejecución de herramienta';
            toolExecutionLogger.finishError(loggedId, errDetail, result);
            return result;
          }
          if (result.warning) {
            toolExecutionLogger.finishWarning(loggedId, result, String(result.warning));
            return result;
          }
        }

        toolExecutionLogger.finishSuccess(loggedId, result);
        return result;
      } catch (err: any) {
        const errorMsg = err?.message || String(err);
        logger.error('TOOL', `Error al ejecutar handler de "${name}":`, errorMsg);
        const errorPayload = {
          status: 'error',
          name,
          error: errorMsg,
          message: errorMsg
        };
        toolExecutionLogger.finishError(loggedId, err, errorPayload);
        return errorPayload;
      }
    }

    const unknownPayload = {
      status: 'error',
      error: 'unknown_tool',
      name,
      message: `Herramienta "${name}" no reconocida.`
    };
    toolExecutionLogger.finishError(loggedId, unknownPayload.message, unknownPayload);
    return unknownPayload;
  }

  /**
   * Ejecuta un lote de llamadas a herramientas con aislamiento individual de errores y trazabilidad completa.
   * Si una herramienta falla, retorna el error estructurado sin tumbar las demás.
   */
  async executeCalls(
    calls: GeminiLiveToolCall[],
    context: ToolExecutionContext = {}
  ): Promise<GeminiLiveToolResponse[]> {
    if (!Array.isArray(calls)) return [];
    const responses: GeminiLiveToolResponse[] = [];

    for (const call of calls) {
      const { id, name, args } = call;
      if (context.isCallCancelled?.(id) || context.signal?.aborted) continue;
      const controller = new AbortController();
      const cancelIfNeeded = () => {
        if (context.isCallCancelled?.(id) || context.signal?.aborted) controller.abort();
      };
      cancelIfNeeded();
      const cancellationPoll = setInterval(cancelIfNeeded, 25);
      context.onToolExecutionStart?.(name, args);
      logger.info('TOOL', `Ejecutando herramienta local "${name}"...`, args);

      let result: any;
      try {
        result = await this.executeTool(name, args || {}, { ...context, signal: controller.signal }, id);
        logger.info('TOOL', `Resultado de "${name}":`, result);
      } catch (err: any) {
        const errorMsg = err?.message || String(err);
        logger.error('TOOL', `Error crítico al ejecutar herramienta ${name}:`, errorMsg);
        result = {
          status: 'error',
          error: errorMsg,
          message: errorMsg
        };
      } finally {
        clearInterval(cancellationPoll);
      }

      context.onToolExecutionEnd?.(name, result);

      if (context.isCallCancelled?.(id) || context.signal?.aborted) continue;

      const verifiedOutput = toolExecutionVerifier.verifyAndSanitize(name, args || {}, result);
      logger.info('TOOL', `Verificación de "${name}":`, {
        verified_success: verifiedOutput.verified_success,
        action_completed: verifiedOutput.action_completed,
        summary: verifiedOutput.execution_summary
      });

      responses.push({
        id,
        name,
        response: {
          result: verifiedOutput,
          output: verifiedOutput
        }
      });
    }

    return responses;
  }
}
