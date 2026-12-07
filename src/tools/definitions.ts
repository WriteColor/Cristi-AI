import { FunctionDeclaration } from '../gemini/types.js';

export const SYSTEM_TOOLS: FunctionDeclaration[] = [
  {
    name: 'execute_system_command',
    description: 'Ejecuta un comando en la shell del sistema operativo (PowerShell por defecto, CMD o Bash) con permisos totales. Úsalo para abrir programas, gestionar procesos, consultar hardware, instalar paquetes, manipular archivos o automatizar cualquier tarea del ordenador.',
    behavior: 'NON_BLOCKING',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'El comando exacto a ejecutar en la consola.'
        },
        shell: {
          type: 'string',
          enum: ['powershell', 'cmd', 'bash'],
          description: 'El entorno de shell a utilizar. Por defecto powershell.'
        }
      },
      required: ['command']
    }
  },
  {
    name: 'capture_screen',
    description: 'Toma una captura de pantalla fresca de alta resolución de la pantalla del usuario en este milisegundo exacto para inspeccionar y analizar lo que tiene abierto.',
    behavior: 'NON_BLOCKING',
    parameters: {
      type: 'object',
      properties: {
        reason: {
          type: 'string',
          description: 'El motivo por el cual se captura la pantalla (ej. inspeccionar código, ventana activa, etc.).'
        }
      }
    }
  }
];
