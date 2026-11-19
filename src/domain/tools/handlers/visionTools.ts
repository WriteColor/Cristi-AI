import type { IToolHandler } from '../IToolHandler';
import { getElectronBridge } from '../../../services/desktop/ElectronBridge';

export const captureScreenHandler: IToolHandler = {
  name: 'capture_screen',
  declaration: {
    name: 'capture_screen',
    description: 'Captura un fotograma inmediato de la pantalla actual para observar lo que Ariel está viendo. Úsalo cuando te pida ver, leer o analizar su pantalla. Devuelve el fotograma recién capturado en alta resolución para que lo analices antes de responder.',
    behavior: 'NON_BLOCKING',
    parameters: {
      type: 'OBJECT',
      properties: {},
      required: []
    }
  },
  async execute(_args, _context) {
    const bridge = await getElectronBridge();
    const frameData = await bridge.captureScreenFresh();
    return {
      status: 'success',
      action_completed: true,
      frame_data: frameData,
      timestamp: Date.now(),
      message: 'Fotograma de pantalla completa capturado con éxito.'
    };
  }
};

export const visionTools: IToolHandler[] = [captureScreenHandler];
