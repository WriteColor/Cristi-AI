import { LiveModelProfile } from '../gemini/models.js';
import { FunctionDeclaration, ToolDefinitionSpec } from '../gemini/types.js';

export type CapabilityPackName =
  | 'network'
  | 'media_audio'
  | 'memory_notes'
  | 'system_info'
  | 'audio_dsp';

export const CORE_TOOL_SPECS: ToolDefinitionSpec[] = [
  {
    pack: 'core',
    preferredBehavior: 'NON_BLOCKING',
    declaration: {
      name: 'execute_system_command',
      description:
        'Ejecuta comandos reales en Windows (PowerShell por defecto, CMD o Git Bash). Soporta cwd, timeout_ms y background=true para lanzar apps o servidores sin bloquear.',
      parameters: {
        type: 'OBJECT',
        properties: {
          command: { type: 'STRING', description: 'Comando exacto a ejecutar.' },
          shell: {
            type: 'STRING',
            enum: ['powershell', 'cmd', 'bash'],
            description: 'Entorno de shell (por defecto powershell).',
          },
          cwd: { type: 'STRING', description: 'Directorio de trabajo opcional.' },
          timeout_ms: { type: 'NUMBER', description: 'Timeout en ms (default 60000).' },
          background: {
            type: 'BOOLEAN',
            description: 'Si true, inicia en segundo plano y devuelve jobId/PID al instante.',
          },
        },
        required: ['command'],
      },
    },
  },
  {
    pack: 'core',
    preferredBehavior: 'BLOCKING',
    declaration: {
      name: 'capture_screen',
      description:
        'Captura un fotograma fresco de alta resolución de la pantalla actual en este instante y lo envía a tu visión.',
      parameters: {
        type: 'OBJECT',
        properties: {
          reason: { type: 'STRING', description: 'Motivo de la captura.' },
        },
      },
    },
  },
  {
    pack: 'core',
    preferredBehavior: 'BLOCKING',
    declaration: {
      name: 'set_vision_mode',
      description: 'Cambia la fuente de video continua en tiempo real (pantalla, cámara o apagada).',
      parameters: {
        type: 'OBJECT',
        properties: {
          mode: {
            type: 'STRING',
            enum: ['off', 'screen', 'camera'],
            description: 'Modo de visión continuo.',
          },
        },
        required: ['mode'],
      },
    },
  },
  {
    pack: 'core',
    preferredBehavior: 'BLOCKING',
    declaration: {
      name: 'draw_visual_guide',
      description:
        'Dibuja anotaciones visuales transparentes sobre la pantalla (box, circle, arrow, text) en coordenadas normalizadas [0..1000] o limpia el overlay.',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: { type: 'STRING', enum: ['draw', 'clear'] },
          duration_ms: { type: 'NUMBER', description: 'Duración antes de auto-ocultar (ms).' },
          annotations: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                type: { type: 'STRING', enum: ['box', 'circle', 'arrow', 'text'] },
                x: { type: 'NUMBER' },
                y: { type: 'NUMBER' },
                width: { type: 'NUMBER' },
                height: { type: 'NUMBER' },
                to_x: { type: 'NUMBER' },
                to_y: { type: 'NUMBER' },
                label: { type: 'STRING' },
                color: { type: 'STRING', enum: ['cyan', 'magenta', 'yellow', 'green', 'red'] },
              },
              required: ['type', 'x', 'y'],
            },
          },
        },
        required: ['action'],
      },
    },
  },
  {
    pack: 'core',
    preferredBehavior: 'BLOCKING',
    declaration: {
      name: 'window_control',
      description:
        'Control nativo Win32 de ventanas abiertas: listar ventanas reales, restaurar minimizadas, traer al frente (focus), maximizar, minimizar, cerrar o mover/redimensionar.',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: {
            type: 'STRING',
            enum: ['list', 'focus', 'restore', 'maximize', 'minimize', 'close', 'move_resize'],
          },
          query: {
            type: 'STRING',
            description: 'Subcadena del título de ventana o nombre de proceso (ej. explorer, chrome, code).',
          },
          hwnd: { type: 'STRING', description: 'Identificador HWND opcional obtenido de list.' },
          x: { type: 'NUMBER', description: 'Posición X (px o [0..1000] normalizado si normalized=true).' },
          y: { type: 'NUMBER' },
          width: { type: 'NUMBER' },
          height: { type: 'NUMBER' },
        },
        required: ['action'],
      },
    },
  },
  {
    pack: 'core',
    preferredBehavior: 'BLOCKING',
    declaration: {
      name: 'input_control',
      description:
        'Automatización directa de ratón y teclado sobre la interfaz gráfica usando coordenadas normalizadas [0..1000] relativas a la pantalla.',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: {
            type: 'STRING',
            enum: ['click', 'double_click', 'right_click', 'move', 'scroll', 'type_text', 'press_key'],
          },
          x: { type: 'NUMBER', description: 'Coordenada X normalizada [0..1000].' },
          y: { type: 'NUMBER', description: 'Coordenada Y normalizada [0..1000].' },
          delta: { type: 'NUMBER', description: 'Unidades de scroll (+ arriba, - abajo).' },
          text: { type: 'STRING', description: 'Texto a escribir o combinación de teclas (ej. ^c, %{TAB}, {ENTER}, #d).' },
        },
        required: ['action'],
      },
    },
  },
  {
    pack: 'core',
    preferredBehavior: 'BLOCKING',
    declaration: {
      name: 'filesystem_tool',
      description:
        'Operaciones rápidas y seguras sobre archivos y carpetas (leer, escribir, editar, listar, buscar archivos o texto).',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: {
            type: 'STRING',
            enum: ['read', 'write', 'append', 'edit', 'list', 'find', 'grep', 'stat', 'mkdir', 'delete'],
          },
          path: { type: 'STRING', description: 'Ruta del archivo o directorio.' },
          content: { type: 'STRING', description: 'Contenido para write/append.' },
          target: { type: 'STRING', description: 'Texto exacto a reemplazar en edit.' },
          replacement: { type: 'STRING', description: 'Nuevo texto en edit.' },
          pattern: { type: 'STRING', description: 'Patrón de búsqueda para find o grep.' },
          start_line: { type: 'NUMBER', description: 'Línea inicial (1-indexed) para read.' },
          end_line: { type: 'NUMBER', description: 'Línea final para read.' },
        },
        required: ['action', 'path'],
      },
    },
  },
  {
    pack: 'core',
    preferredBehavior: 'BLOCKING',
    declaration: {
      name: 'clipboard_tool',
      description: 'Lee o escribe texto en el portapapeles de Windows.',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: { type: 'STRING', enum: ['get', 'set'] },
          text: { type: 'STRING', description: 'Texto a copiar al portapapeles cuando action=set.' },
        },
        required: ['action'],
      },
    },
  },
  {
    pack: 'core',
    preferredBehavior: 'BLOCKING',
    declaration: {
      name: 'process_manager',
      description:
        'Gestiona procesos del sistema (top CPU/RAM, buscar, terminar por PID/nombre) y trabajos en segundo plano iniciados con execute_system_command.',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: {
            type: 'STRING',
            enum: ['top', 'find', 'kill', 'bg_list', 'bg_output', 'bg_stop'],
          },
          query: { type: 'STRING', description: 'Nombre de proceso, PID o jobId.' },
          limit: { type: 'NUMBER', description: 'Cantidad máxima de resultados (default 15).' },
        },
        required: ['action'],
      },
    },
  },
  {
    pack: 'core',
    preferredBehavior: 'BLOCKING',
    declaration: {
      name: 'manage_capabilities',
      description:
        'Carga bajo demanda o invoca directamente paquetes de herramientas especializadas: network (http_fetch, network_diagnostics), media_audio (system_volume, media_key, list_audio_devices), memory_notes (save_note, list_notes, delete_note), system_info (hardware_status), audio_dsp (configure_mic_dsp).',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: {
            type: 'STRING',
            enum: ['list_packs', 'load_pack', 'unload_pack', 'invoke'],
            description:
              'list_packs lista paquetes; load_pack activa herramientas nativas en Gemini 4 Live o muestra su firma; invoke ejecuta directamente una capacidad en cualquier modelo.',
          },
          pack: {
            type: 'STRING',
            enum: ['network', 'media_audio', 'memory_notes', 'system_info', 'audio_dsp'],
          },
          capability: {
            type: 'STRING',
            description: 'Nombre de la capacidad al usar action=invoke.',
          },
          params: {
            type: 'OBJECT',
            description: 'Parámetros JSON de la capacidad al usar action=invoke.',
          },
        },
        required: ['action'],
      },
    },
  },
];

export const PACK_TOOL_SPECS: Record<CapabilityPackName, ToolDefinitionSpec[]> = {
  network: [
    {
      pack: 'network',
      preferredBehavior: 'NON_BLOCKING',
      declaration: {
        name: 'http_fetch',
        description: 'Realiza peticiones HTTP/HTTPS (GET, POST, PUT, DELETE) a APIs o URLs y devuelve código, cabeceras y cuerpo.',
        parameters: {
          type: 'OBJECT',
          properties: {
            url: { type: 'STRING' },
            method: { type: 'STRING', enum: ['GET', 'POST', 'PUT', 'DELETE'] },
            headers: { type: 'OBJECT' },
            body: { type: 'STRING' },
          },
          required: ['url'],
        },
      },
    },
    {
      pack: 'network',
      preferredBehavior: 'NON_BLOCKING',
      declaration: {
        name: 'network_diagnostics',
        description: 'Diagnóstico de red: ping, prueba de puerto TCP, puertos en escucha, IP local/pública o estado Wi-Fi.',
        parameters: {
          type: 'OBJECT',
          properties: {
            action: { type: 'STRING', enum: ['ping', 'test_port', 'listening_ports', 'ip_info'] },
            host: { type: 'STRING' },
            port: { type: 'NUMBER' },
          },
          required: ['action'],
        },
      },
    },
  ],
  media_audio: [
    {
      pack: 'media_audio',
      preferredBehavior: 'BLOCKING',
      declaration: {
        name: 'system_volume',
        description: 'Controla el volumen maestro de Windows (subir, bajar, silenciar/activar o establecer porcentaje aproximado).',
        parameters: {
          type: 'OBJECT',
          properties: {
            action: { type: 'STRING', enum: ['up', 'down', 'mute_toggle', 'set_percent'] },
            percent: { type: 'NUMBER', description: '0..100 para set_percent.' },
          },
          required: ['action'],
        },
      },
    },
    {
      pack: 'media_audio',
      preferredBehavior: 'BLOCKING',
      declaration: {
        name: 'media_key',
        description: 'Envía teclas multimedia de reproducción (play_pause, next, prev, stop).',
        parameters: {
          type: 'OBJECT',
          properties: {
            action: { type: 'STRING', enum: ['play_pause', 'next', 'prev', 'stop'] },
          },
          required: ['action'],
        },
      },
    },
    {
      pack: 'media_audio',
      preferredBehavior: 'BLOCKING',
      declaration: {
        name: 'list_audio_devices',
        description: 'Lista los dispositivos de audio activos de entrada y salida en Windows.',
        parameters: { type: 'OBJECT', properties: {} },
      },
    },
  ],
  memory_notes: [
    {
      pack: 'memory_notes',
      preferredBehavior: 'BLOCKING',
      declaration: {
        name: 'save_note',
        description: 'Guarda una nota o recordatorio persistente para futuras sesiones.',
        parameters: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING' },
            content: { type: 'STRING' },
            tags: { type: 'ARRAY', items: { type: 'STRING' } },
          },
          required: ['title', 'content'],
        },
      },
    },
    {
      pack: 'memory_notes',
      preferredBehavior: 'BLOCKING',
      declaration: {
        name: 'list_notes',
        description: 'Lista o busca notas guardadas por Cristi.',
        parameters: {
          type: 'OBJECT',
          properties: {
            query: { type: 'STRING' },
          },
        },
      },
    },
    {
      pack: 'memory_notes',
      preferredBehavior: 'BLOCKING',
      declaration: {
        name: 'delete_note',
        description: 'Elimina una nota guardada por su id o título exacto.',
        parameters: {
          type: 'OBJECT',
          properties: {
            id_or_title: { type: 'STRING' },
          },
          required: ['id_or_title'],
        },
      },
    },
  ],
  system_info: [
    {
      pack: 'system_info',
      preferredBehavior: 'BLOCKING',
      declaration: {
        name: 'hardware_status',
        description: 'Obtiene estado actual de CPU, RAM, discos, batería, monitores y tiempo de actividad.',
        parameters: { type: 'OBJECT', properties: {} },
      },
    },
  ],
  audio_dsp: [
    {
      pack: 'audio_dsp',
      preferredBehavior: 'BLOCKING',
      declaration: {
        name: 'configure_mic_dsp',
        description:
          'Ajusta en vivo el pipeline de micrófono Rust: modo de cancelación de ruido (off, balanced, aggressive), ganancia manual (0=auto, 1.0..8.0) o compuerta de eco (adaptive, passthrough, strict).',
        parameters: {
          type: 'OBJECT',
          properties: {
            ns_mode: { type: 'STRING', enum: ['off', 'balanced', 'aggressive'] },
            gain: { type: 'NUMBER', description: '0 para auto AGC, o multiplicador 1.0..8.0' },
            echo_gate: { type: 'STRING', enum: ['adaptive', 'passthrough', 'strict'] },
          },
        },
      },
    },
  ],
};

export function buildFunctionDeclarations(
  profile: LiveModelProfile,
  activePacks: ReadonlySet<CapabilityPackName>
): FunctionDeclaration[] {
  const specs: ToolDefinitionSpec[] = [...CORE_TOOL_SPECS];
  for (const pack of activePacks) {
    const packSpecs = PACK_TOOL_SPECS[pack];
    if (packSpecs) {
      specs.push(...packSpecs);
    }
  }

  return specs.map((spec) => {
    const decl: FunctionDeclaration = { ...spec.declaration };
    if (profile.supportsToolBehavior) {
      decl.behavior = profile.requiresNonBlockingTools ? 'NON_BLOCKING' : spec.preferredBehavior;
    }
    return decl;
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function buildLiveToolsPayload(
  profile: LiveModelProfile,
  activePacks: ReadonlySet<CapabilityPackName>,
  googleSearchEnabled: boolean
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): any[] {
  if (profile.isTranslateOnly || profile.isTranscribeOnly) {
    return [];
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tools: any[] = [];
  if (googleSearchEnabled && profile.supportsGoogleSearch) {
    tools.push({ googleSearch: {} });
  }
  tools.push({
    functionDeclarations: buildFunctionDeclarations(profile, activePacks),
  });
  return tools;
}

export function getToolPreferredBehavior(name: string): 'BLOCKING' | 'NON_BLOCKING' {
  for (const spec of CORE_TOOL_SPECS) {
    if (spec.declaration.name === name) return spec.preferredBehavior;
  }
  for (const packSpecs of Object.values(PACK_TOOL_SPECS)) {
    for (const spec of packSpecs) {
      if (spec.declaration.name === name) return spec.preferredBehavior;
    }
  }
  return 'BLOCKING';
}

export function describeAllPacks(): Record<string, Array<{ name: string; description: string; parameters?: unknown }>> {
  const summary: Record<string, Array<{ name: string; description: string; parameters?: unknown }>> = {};
  for (const [packName, specs] of Object.entries(PACK_TOOL_SPECS)) {
    summary[packName] = specs.map((s) => ({
      name: s.declaration.name,
      description: s.declaration.description,
      parameters: s.declaration.parameters,
    }));
  }
  return summary;
}
