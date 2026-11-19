import { ToolRegistry } from './ToolRegistry';
import { triggerCompanionGestureHandler } from './handlers/avatarTools';
import { captureScreenHandler } from './handlers/visionTools';
import { computerInputHandler } from './handlers/computerInputTools';
import { windowsControlHandler } from './handlers/windowsControlTools';
import { systemCommandHandler } from './handlers/systemCommandTools';
import { spotifyControlHandler } from './handlers/spotifyTools';

export * from './IToolHandler';
export * from './ToolRegistry';
export * from './ToolExecutionLogger';
export * from './ToolExecutionVerifier';
export * from './ToolExecutor';
export * from './handlers/avatarTools';
export * from './handlers/visionTools';
export * from './handlers/computerInputTools';
export * from './handlers/windowsControlTools';
export * from './handlers/systemCommandTools';
export * from './handlers/spotifyTools';

// Legacy compatibility exports
export * from './handlers/systemTools';
export * from './handlers/computerTools';
export * from './handlers/windowsMediaTools';
export * from './handlers/loggerTools';

/**
 * Registro unificado maestro de 6 herramientas no bloqueantes de Cristi AI:
 * 1. trigger_companion_gesture (Live2D Cubism)
 * 2. capture_screen (Visión fresca bajo demanda)
 * 3. computer_input (Ratón y teclado Win32 nativo)
 * 4. windows_control (Gestión de ventanas, apps y portapapeles)
 * 5. system_command (PowerShell/CMD y operaciones de archivos)
 * 6. spotify_control (Spotify Web API nativo y SMTC)
 */
export const MASTER_TOOLS = [
  triggerCompanionGestureHandler,
  captureScreenHandler,
  computerInputHandler,
  windowsControlHandler,
  systemCommandHandler,
  spotifyControlHandler
];

export const toolRegistry = new ToolRegistry();

toolRegistry.registerMany(MASTER_TOOLS);

export default toolRegistry;
