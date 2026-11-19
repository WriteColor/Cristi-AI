import { credentialVault } from './CredentialVault';

/**
 * Cristi AI - Broker de Sesión Live
 * Provee la credencial autenticada para las sesiones Gemini Multimodal Live API.
 * El canal IPC está estrictamente blindado en el proceso principal mediante handleTrusted,
 * garantizando que solo la ventana principal autorizada pueda solicitar el token.
 */
export async function issueLiveToken(_model?: string, _purpose?: string): Promise<string> {
  let key = await credentialVault.get('gemini.apiKey');
  if (!key) {
    key = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY || null;
  }
  if (!key) throw new Error('Configura la credencial Gemini de Cristi AI en Ajustes.');

  return key;
}

