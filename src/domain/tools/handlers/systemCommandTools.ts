import type { IToolHandler, ToolExecutionContext, GeminiFunctionDeclaration } from '../IToolHandler';
import { getElectronBridge } from '../../../services/desktop/ElectronBridge';

const DANGEROUS_COMMAND_PATTERNS = [
  /format\s+[a-z]:/i,
  /\bdiskpart\b/i,
  /\bbcdedit\b/i,
  /cipher\s+\/w/i,
  /\b(rmdir|del|erase|remove-item)\b.*[\\/](windows|system32|systemroot)/i,
  /\b(rmdir|del|erase|remove-item)\b.*([a-z]:[\\/]?\*?["']?\s*$)/i,
];

function isCommandSafe(command: string): boolean {
  if (typeof command !== 'string' || !command.trim()) return false;
  const trimmed = command.trim();
  for (const pattern of DANGEROUS_COMMAND_PATTERNS) {
    if (pattern.test(trimmed)) {
      return false;
    }
  }
  return true;
}

export const systemCommandDeclaration: GeminiFunctionDeclaration = {
  name: 'system_command',
  description: 'Ejecuta comandos de consola en PowerShell/CMD con timeout y salvaguardas de seguridad, o realiza operaciones directas sobre el sistema de archivos (leer, escribir, listar, mover y eliminar archivos).',
  behavior: 'NON_BLOCKING',
  parameters: {
    type: 'OBJECT',
    properties: {
      action: {
        type: 'STRING',
        enum: ['execute_command', 'read_file', 'write_file', 'list_dir', 'move_file', 'delete_file'],
        description: 'Acción a realizar en el sistema operativo.'
      },
      command: {
        type: 'STRING',
        description: 'Comando de consola a ejecutar en PowerShell para "execute_command".'
      },
      cwd: {
        type: 'STRING',
        description: 'Directorio de trabajo para "execute_command".'
      },
      timeout_ms: {
        type: 'INTEGER',
        description: 'Tiempo límite de ejecución en milisegundos para "execute_command" (por defecto 30000).'
      },
      path: {
        type: 'STRING',
        description: 'Ruta del archivo o carpeta para "read_file", "write_file", "list_dir", o "delete_file".'
      },
      content: {
        type: 'STRING',
        description: 'Contenido a escribir para "write_file".'
      },
      append: {
        type: 'BOOLEAN',
        description: 'Si es true, agrega el contenido al final sin sobrescribir en "write_file".'
      },
      destination_path: {
        type: 'STRING',
        description: 'Ruta de destino para "move_file".'
      },
      recursive: {
        type: 'BOOLEAN',
        description: 'Si es true, elimina recursivamente carpetas en "delete_file".'
      }
    },
    required: ['action']
  }
};

export const systemCommandHandler: IToolHandler = {
  name: 'system_command',
  declaration: systemCommandDeclaration,
  async execute(
    args: {
      action?: 'execute_command' | 'read_file' | 'write_file' | 'list_dir' | 'move_file' | 'delete_file';
      command?: string;
      cwd?: string;
      timeout_ms?: number;
      path?: string;
      content?: string;
      append?: boolean;
      destination_path?: string;
      recursive?: boolean;
    },
    context?: ToolExecutionContext
  ) {
    if (context?.signal?.aborted) {
      return { status: 'cancelled', message: 'Comando de sistema cancelado por señal de aborto.', cancelled: true };
    }

    const { action } = args || {};
    const bridge = await getElectronBridge();

    switch (action) {
      case 'execute_command': {
        if (!args?.command || typeof args.command !== 'string' || !args.command.trim()) {
          return { status: 'error', action: 'execute_command', message: 'Parámetro "command" requerido.' };
        }
        const cmd = args.command.trim();

        if (!isCommandSafe(cmd)) {
          return {
            status: 'error',
            action: 'execute_command',
            command: cmd,
            message: 'Comando bloqueado por salvaguardas de seguridad del sistema.'
          };
        }

        const timeoutMs = typeof args.timeout_ms === 'number' && args.timeout_ms > 0 ? args.timeout_ms : 30000;
        const res = await bridge.executeTerminalCommand(cmd, args.cwd, timeoutMs);

        if (res?.exitCode === 0) {
          return {
            status: 'success',
            action: 'execute_command',
            command: cmd,
            stdOut: res.stdOut ?? '',
            stdErr: '',
            exitCode: 0,
            message: 'Comando ejecutado con éxito.'
          };
        } else {
          const rawErr = res?.error || res?.stdErr || '';
          const cleanErr = rawErr
            .replace(/#<\s*CLIXML[\s\S]*?<\/Objs>/gi, '')
            .replace(/<Objs[\s\S]*?<\/Objs>/gi, '')
            .trim();
          return {
            status: 'error',
            action: 'execute_command',
            command: cmd,
            stdOut: res?.stdOut ?? '',
            stdErr: cleanErr,
            exitCode: res?.exitCode ?? 1,
            message: cleanErr || `El comando finalizó con código de error ${res?.exitCode ?? 1}.`
          };
        }
      }

      case 'read_file': {
        if (!args?.path || typeof args.path !== 'string') {
          return { status: 'error', action: 'read_file', message: 'Parámetro "path" requerido.' };
        }
        try {
          const content = await bridge.readFile({ scope: 'workspaceApproved', path: args.path });
          return {
            status: 'success',
            action: 'read_file',
            path: args.path,
            content: content.length > 8000 ? content.slice(0, 8000) + '\n... [Contenido truncado a 8000 caracteres]' : content,
            length: content.length,
            message: `Archivo "${args.path}" leído con éxito (${content.length} caracteres).`
          };
        } catch (err: any) {
          return {
            status: 'error',
            action: 'read_file',
            path: args.path,
            message: err?.message || 'Error al leer el archivo.'
          };
        }
      }

      case 'write_file': {
        if (!args?.path || typeof args.path !== 'string') {
          return { status: 'error', action: 'write_file', message: 'Parámetro "path" requerido.' };
        }
        const contentStr = typeof args.content === 'string' ? args.content : String(args.content ?? '');
        try {
          if (args.append) {
            await bridge.appendFile({ scope: 'workspaceApproved', path: args.path }, contentStr);
          } else {
            await bridge.writeFile({ scope: 'workspaceApproved', path: args.path }, contentStr);
          }
          return {
            status: 'success',
            action: 'write_file',
            path: args.path,
            bytes_written: contentStr.length,
            append: Boolean(args.append),
            message: `Archivo "${args.path}" ${args.append ? 'actualizado (append)' : 'escrito'} con éxito (${contentStr.length} caracteres).`
          };
        } catch (err: any) {
          return {
            status: 'error',
            action: 'write_file',
            path: args.path,
            message: err?.message || 'Error al escribir el archivo.'
          };
        }
      }

      case 'list_dir': {
        const dirPath = typeof args?.path === 'string' ? args.path : '';
        try {
          const entries = await bridge.readDirectory({ scope: 'workspaceApproved', path: dirPath });
          return {
            status: 'success',
            action: 'list_dir',
            path: dirPath,
            count: entries.length,
            entries: entries.slice(0, 100).map(e => ({
              name: e.entry,
              type: e.type
            })),
            message: `Directorio listado con éxito (${entries.length} elementos encontrados).`
          };
        } catch (err: any) {
          return {
            status: 'error',
            action: 'list_dir',
            path: dirPath,
            message: err?.message || 'Error al listar el directorio.'
          };
        }
      }

      case 'move_file': {
        if (!args?.path || !args?.destination_path) {
          return { status: 'error', action: 'move_file', message: 'Se requieren parámetros "path" y "destination_path".' };
        }
        try {
          const res = await bridge.moveFile(
            { scope: 'workspaceApproved', path: args.path },
            { scope: 'workspaceApproved', path: args.destination_path }
          );
          if (res.success) {
            return {
              status: 'success',
              action: 'move_file',
              source: args.path,
              destination: args.destination_path,
              message: `Elemento movido exitosamente a "${args.destination_path}".`
            };
          }
          return { status: 'error', action: 'move_file', message: res.error || 'No se pudo mover el elemento.' };
        } catch (err: any) {
          return { status: 'error', action: 'move_file', message: err?.message || 'Error al mover el archivo.' };
        }
      }

      case 'delete_file': {
        if (!args?.path || typeof args.path !== 'string') {
          return { status: 'error', action: 'delete_file', message: 'Parámetro "path" requerido.' };
        }
        try {
          const res = await bridge.deleteFile({ scope: 'workspaceApproved', path: args.path }, Boolean(args.recursive));
          if (res.success) {
            return {
              status: 'success',
              action: 'delete_file',
              path: args.path,
              message: `"${args.path}" eliminado correctamente.`
            };
          }
          return { status: 'error', action: 'delete_file', path: args.path, message: res.error || 'No se pudo eliminar el archivo.' };
        } catch (err: any) {
          return { status: 'error', action: 'delete_file', path: args.path, message: err?.message || 'Error al eliminar el archivo.' };
        }
      }

      default:
        return {
          status: 'error',
          action,
          message: `Acción de system_command "${action}" no reconocida. Acciones válidas: execute_command, read_file, write_file, list_dir, move_file, delete_file.`
        };
    }
  }
};

export const systemCommandTools: IToolHandler[] = [systemCommandHandler];
