import type { IToolHandler, ToolExecutionContext } from '../IToolHandler';
import type { ToolExecutionStatus } from '../ToolExecutionLogger';
// @ts-ignore
import { toolExecutionLogger } from '../ToolExecutionLogger.ts';

export const getToolExecutionLogsHandler: IToolHandler = {
  name: 'get_tool_execution_logs',
  declaration: {
    name: 'get_tool_execution_logs',
    description: 'Consulta registros de ejecución de herramientas para diagnosticar fallos técnicos, errores de proceso o excepciones y determinar soluciones alternativas funcionales. Úsalo cuando una herramienta haya fallado o no haya respondido como esperabas. Queda estrictamente prohibido usar esta herramienta para recordar de qué estabas hablando con el usuario.',
    parameters: {
      type: 'OBJECT',
      properties: {
        tool_name: {
          type: 'STRING',
          description: 'Nombre de la herramienta específica que deseas diagnosticar (ej: "spotify_play", "capture_vision", "run_command", "browser_play_youtube_video"). Opcional.'
        },
        status: {
          type: 'STRING',
          enum: ['error', 'warning', 'cancelled', 'success', 'all'],
          description: 'Filtro por estado de ejecución. Por defecto "error" para diagnosticar fallos.'
        },
        limit: {
          type: 'NUMBER',
          description: 'Cantidad máxima de registros a inspeccionar (por defecto 5, máximo 15).'
        }
      }
    }
  },
  async execute(args: { limit?: number; status?: string; tool_name?: string }, context?: ToolExecutionContext) {
    if (context?.signal?.aborted) return { status: 'cancelled', message: 'Consulta de logs cancelada por señal de aborto.', cancelled: true };
    const limit = Math.min(15, Math.max(1, Number(args?.limit) || 5));
    const statusFilter = (args?.status && args.status !== 'all') ? (args.status as ToolExecutionStatus) : 'error';
    let history = toolExecutionLogger.getHistory(50, statusFilter);

    if (args?.tool_name?.trim()) {
      const targetTool = args.tool_name.trim().toLowerCase();
      history = history.filter(r => r.toolName.toLowerCase().includes(targetTool));
    }

    const limited = history.slice(0, limit);
    const stats = toolExecutionLogger.getStatistics();

    return {
      status: 'success',
      total_found: limited.length,
      overall_errors_count: stats.error,
      diagnostics: limited.map(r => ({
        id: r.id,
        tool: r.toolName,
        status: r.status,
        durationMs: r.durationMs,
        startedAt: new Date(r.startedAt).toLocaleTimeString(),
        error: r.error,
        warning: r.warning,
        rootCause: r.rootCause ? {
          category: r.rootCause.category,
          code: r.rootCause.code,
          message: r.rootCause.message,
          remediation: r.rootCause.remediationSuggestion
        } : undefined
      })),
      guidance: limited.length === 0
        ? 'No se encontraron errores registrados para la herramienta consultada.'
        : 'Revisa las causas raíz (rootCause) y remediaciones sugeridas para elegir una herramienta alternativa o ajustar los parámetros.'
    };
  }
};

export const loggerTools: IToolHandler[] = [];


