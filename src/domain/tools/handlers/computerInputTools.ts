import type { IToolHandler, ToolExecutionContext, GeminiFunctionDeclaration } from '../IToolHandler';
import { getElectronBridge } from '../../../services/desktop/ElectronBridge';

export const computerInputDeclaration: GeminiFunctionDeclaration = {
  name: 'computer_input',
  description: 'Controla el ratón y teclado del ordenador del usuario con precisión nativa Win32: hacer clics, mover el cursor, desplazarse (scroll), pulsar teclas/atajos compuestos (ej: "Win+d", "Ctrl+c", "Alt+Tab", "Enter") y escribir texto directamente mediante CristiInput.',
  behavior: 'NON_BLOCKING',
  parameters: {
    type: 'OBJECT',
    properties: {
      action: {
        type: 'STRING',
        enum: ['click', 'mouse_move', 'scroll', 'press_key', 'type_text'],
        description: 'Acción de entrada a realizar.'
      },
      coordinate: {
        type: 'ARRAY',
        items: { type: 'INTEGER' },
        description: 'Coordenadas [x, y] en píxeles de pantalla para "click" o "mouse_move".'
      },
      button: {
        type: 'STRING',
        enum: ['left', 'right', 'double', 'middle'],
        description: 'Botón para "click" (por defecto "left", o "double" para doble clic).'
      },
      key: {
        type: 'STRING',
        description: 'Tecla o combinación a pulsar para "press_key" (ej: "Win+d", "Ctrl+v", "Alt+F4", "Enter", "Escape", "Tab").'
      },
      text: {
        type: 'STRING',
        description: 'Texto a tipear directamente para "type_text".'
      },
      scroll_amount: {
        type: 'INTEGER',
        description: 'Cantidad de desplazamiento para "scroll" (positivo hacia abajo, negativo hacia arriba).'
      }
    },
    required: ['action']
  }
};

export const computerInputHandler: IToolHandler = {
  name: 'computer_input',
  declaration: computerInputDeclaration,
  async execute(
    args: {
      action?: 'click' | 'mouse_move' | 'scroll' | 'press_key' | 'type_text';
      coordinate?: [number, number] | number[];
      button?: 'left' | 'right' | 'double' | 'middle';
      key?: string;
      text?: string;
      scroll_amount?: number;
    },
    context?: ToolExecutionContext
  ) {
    if (context?.signal?.aborted) {
      return { status: 'cancelled', message: 'Acción de entrada cancelada por señal de aborto.', cancelled: true };
    }

    const { action } = args || {};
    const bridge = await getElectronBridge();

    switch (action) {
      case 'click': {
        const btn = args?.button || 'left';
        const coords = Array.isArray(args?.coordinate) && args.coordinate.length >= 2 ? (args.coordinate as [number, number]) : undefined;
        const res = await bridge.computerAction({
          action: 'click',
          button: btn,
          coordinate: coords
        });

        if (res && !res.success) {
          return { status: 'error', action: 'click', message: res.error || 'Error al ejecutar el clic.' };
        }

        return {
          status: 'success',
          action: 'click',
          button: btn,
          coordinate: coords,
          message: coords
            ? `Clic (${btn}) ejecutado en coordenadas [${coords[0]}, ${coords[1]}].`
            : `Clic (${btn}) ejecutado en la posición actual del cursor.`
        };
      }

      case 'mouse_move': {
        if (!Array.isArray(args?.coordinate) || args.coordinate.length < 2) {
          return { status: 'error', action: 'mouse_move', message: 'Se requieren coordenadas [x, y] para mover el cursor.' };
        }
        const coords = args.coordinate as [number, number];
        const res = await bridge.computerAction({
          action: 'mouse_move',
          coordinate: coords
        });

        if (res && !res.success) {
          return { status: 'error', action: 'mouse_move', message: res.error || 'Error al mover el cursor.' };
        }

        return {
          status: 'success',
          action: 'mouse_move',
          coordinate: coords,
          message: `Cursor desplazado a [${coords[0]}, ${coords[1]}].`
        };
      }

      case 'scroll': {
        const amount = typeof args?.scroll_amount === 'number' ? args.scroll_amount : 120;
        const res = await bridge.computerAction({
          action: 'scroll',
          scroll_amount: amount
        });

        if (res && !res.success) {
          return { status: 'error', action: 'scroll', message: res.error || 'Error al realizar el scroll.' };
        }

        return {
          status: 'success',
          action: 'scroll',
          scroll_amount: amount,
          message: `Desplazamiento vertical de ${amount}px realizado.`
        };
      }

      case 'press_key': {
        if (!args?.key || typeof args.key !== 'string' || !args.key.trim()) {
          return { status: 'error', action: 'press_key', message: 'Parámetro "key" requerido para press_key.' };
        }
        const key = args.key.trim();
        const res = await bridge.computerAction({
          action: 'press_key',
          key
        });

        if (res && !res.success) {
          return { status: 'error', action: 'press_key', key, message: res.error || `Error al presionar la tecla "${key}".` };
        }

        return {
          status: 'success',
          action: 'press_key',
          key,
          message: `Tecla o atajo "${key}" presionado con éxito.`
        };
      }

      case 'type_text': {
        if (typeof args?.text !== 'string' || !args.text) {
          return { status: 'error', action: 'type_text', message: 'Parámetro "text" requerido para type_text.' };
        }
        const text = args.text;
        const res = await bridge.computerAction({
          action: 'type_text',
          text
        });

        if (res && !res.success) {
          return { status: 'error', action: 'type_text', message: res.error || 'Error al escribir el texto.' };
        }

        return {
          status: 'success',
          action: 'type_text',
          length: text.length,
          message: `Texto escrito con éxito (${text.length} caracteres).`
        };
      }

      default:
        return {
          status: 'error',
          action,
          message: `Acción de computer_input "${action}" no reconocida. Acciones válidas: click, mouse_move, scroll, press_key, type_text.`
        };
    }
  }
};

export const computerInputTools: IToolHandler[] = [computerInputHandler];
