import type { IToolHandler, ToolExecutionContext, GeminiFunctionDeclaration } from '../IToolHandler';
import { getElectronBridge } from '../../../services/desktop/ElectronBridge';

export const windowsControlDeclaration: GeminiFunctionDeclaration = {
  name: 'windows_control',
  description: 'Gestiona las ventanas de aplicaciones abiertas en Windows (listar ventanas, enfocar, minimizar, maximizar, restaurar, cerrar), aplicaciones instaladas (listar o abrir apps) y el portapapeles del sistema (leer o copiar texto).',
  behavior: 'NON_BLOCKING',
  parameters: {
    type: 'OBJECT',
    properties: {
      action: {
        type: 'STRING',
        enum: ['list_windows', 'focus_window', 'manage_window', 'list_apps', 'launch_app', 'get_clipboard', 'set_clipboard'],
        description: 'Acción de control de Windows a realizar.'
      },
      query: {
        type: 'STRING',
        description: 'Nombre de aplicación, título de ventana o HWND para "focus_window" o "manage_window".'
      },
      window_state: {
        type: 'STRING',
        enum: ['minimize', 'maximize', 'restore', 'close'],
        description: 'Estado a aplicar en "manage_window".'
      },
      app_name: {
        type: 'STRING',
        description: 'Nombre de la aplicación o ejecutable para "launch_app", o término de filtro para "list_apps".'
      },
      app_args: {
        type: 'ARRAY',
        items: { type: 'STRING' },
        description: 'Argumentos de línea de comandos para "launch_app".'
      },
      text: {
        type: 'STRING',
        description: 'Texto a escribir en el portapapeles para "set_clipboard".'
      }
    },
    required: ['action']
  }
};

export const windowsControlHandler: IToolHandler = {
  name: 'windows_control',
  declaration: windowsControlDeclaration,
  async execute(
    args: {
      action?: 'list_windows' | 'focus_window' | 'manage_window' | 'list_apps' | 'launch_app' | 'get_clipboard' | 'set_clipboard';
      query?: string | number;
      window_state?: 'minimize' | 'maximize' | 'restore' | 'close';
      app_name?: string;
      app_args?: string[];
      text?: string;
    },
    context?: ToolExecutionContext
  ) {
    if (context?.signal?.aborted) {
      return { status: 'cancelled', message: 'Control de Windows cancelado por señal de aborto.', cancelled: true };
    }

    const { action } = args || {};
    const bridge = await getElectronBridge();

    switch (action) {
      case 'list_windows': {
        const windows = await bridge.listWindows();
        return {
          status: 'success',
          action: 'list_windows',
          total_windows: windows.length,
          windows: windows.slice(0, 50).map(w => ({
            hwnd: w.hwnd,
            title: w.title,
            process: w.process,
            isMinimized: w.isMinimized,
            isMaximized: w.isMaximized
          })),
          message: `Se encontraron ${windows.length} ventanas abiertas.`
        };
      }

      case 'focus_window': {
        if (!args?.query) {
          return { status: 'error', action: 'focus_window', message: 'Parámetro "query" (nombre o título de ventana) requerido.' };
        }
        const res = await bridge.focusOsWindow(args.query);
        if (res.success) {
          return {
            status: 'success',
            action: 'focus_window',
            query: args.query,
            title: res.title,
            message: `Ventana "${res.title || args.query}" enfocada y traída al frente con éxito.`
          };
        }
        return {
          status: 'error',
          action: 'focus_window',
          query: args.query,
          message: res.error || `No se encontró ninguna ventana abierta que coincida con "${args.query}".`
        };
      }

      case 'manage_window': {
        if (!args?.query || !args?.window_state) {
          return { status: 'error', action: 'manage_window', message: 'Parámetros "query" y "window_state" (minimize/maximize/restore/close) requeridos.' };
        }
        const res = await bridge.manageOsWindow(args.query, args.window_state);
        if (res.success) {
          return {
            status: 'success',
            action: 'manage_window',
            query: args.query,
            window_state: args.window_state,
            message: `Ventana "${args.query}" modificada al estado "${args.window_state}".`
          };
        }
        return {
          status: 'error',
          action: 'manage_window',
          query: args.query,
          message: res.error || `No se pudo aplicar "${args.window_state}" a la ventana "${args.query}".`
        };
      }

      case 'list_apps': {
        const filter = typeof args?.app_name === 'string' ? args.app_name : undefined;
        const apps = await bridge.listInstalledApps(filter);
        return {
          status: 'success',
          action: 'list_apps',
          count: apps.length,
          apps: apps.slice(0, 60),
          message: `Se identificaron ${apps.length} aplicaciones instaladas${filter ? ` que coinciden con "${filter}"` : ''}.`
        };
      }

      case 'launch_app': {
        if (!args?.app_name || typeof args.app_name !== 'string' || !args.app_name.trim()) {
          return { status: 'error', action: 'launch_app', message: 'Parámetro "app_name" requerido.' };
        }
        const res = await bridge.launchApp(args.app_name.trim(), args.app_args || []);
        if (res.success) {
          return {
            status: 'success',
            action: 'launch_app',
            app_name: res.appName || args.app_name,
            path: res.path,
            message: `Aplicación "${res.appName || args.app_name}" iniciada correctamente.`
          };
        }
        return {
          status: 'error',
          action: 'launch_app',
          app_name: args.app_name,
          message: res.error || `No se pudo iniciar la aplicación "${args.app_name}".`
        };
      }

      case 'get_clipboard': {
        const content = await bridge.getClipboardText();
        return {
          status: 'success',
          action: 'get_clipboard',
          content,
          length: content.length,
          message: 'Texto del portapapeles obtenido correctamente.'
        };
      }

      case 'set_clipboard': {
        const text = typeof args?.text === 'string' ? args.text : '';
        await bridge.setClipboardText(text);
        return {
          status: 'success',
          action: 'set_clipboard',
          length: text.length,
          message: `Texto copiado al portapapeles con éxito (${text.length} caracteres).`
        };
      }

      default:
        return {
          status: 'error',
          action,
          message: `Acción de windows_control "${action}" no reconocida. Acciones válidas: list_windows, focus_window, manage_window, list_apps, launch_app, get_clipboard, set_clipboard.`
        };
    }
  }
};

export const windowsControlTools: IToolHandler[] = [windowsControlHandler];
