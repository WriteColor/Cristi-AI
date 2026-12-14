import type { PrebuiltVoiceInfo } from './GeminiLiveClient.js';

export interface VoiceCatalogEntry {
  id: string;
  displayName: string;
  style: string;
  gender?: string;
  languageCode?: string;
  accent?: string;
  persona?: string;
  pitch?: string;
  description?: string;
  isClassic: boolean;
}

/**
 * Las 30 voces clásicas de estudio de Gemini Live / TTS.
 * Disponibles inmediatamente sin consultar la API.
 */
export const CLASSIC_VOICES: readonly VoiceCatalogEntry[] = [
  { id: 'Sulafat', displayName: 'Sulafat', style: 'Warm', gender: 'female', isClassic: true },
  { id: 'Despina', displayName: 'Despina', style: 'Smooth', gender: 'female', isClassic: true },
  { id: 'Achernar', displayName: 'Achernar', style: 'Soft', gender: 'female', isClassic: true },
  { id: 'Vindemiatrix', displayName: 'Vindemiatrix', style: 'Gentle', gender: 'female', isClassic: true },
  { id: 'Aoede', displayName: 'Aoede', style: 'Breezy', gender: 'female', isClassic: true },
  { id: 'Leda', displayName: 'Leda', style: 'Youthful', gender: 'female', isClassic: true },
  { id: 'Callirrhoe', displayName: 'Callirrhoe', style: 'Easy-going', gender: 'female', isClassic: true },
  { id: 'Kore', displayName: 'Kore', style: 'Firm', gender: 'female', isClassic: true },
  { id: 'Zephyr', displayName: 'Zephyr', style: 'Bright', gender: 'female', isClassic: true },
  { id: 'Autonoe', displayName: 'Autonoe', style: 'Bright', gender: 'female', isClassic: true },
  { id: 'Laomedeia', displayName: 'Laomedeia', style: 'Upbeat', gender: 'female', isClassic: true },
  { id: 'Pulcherrima', displayName: 'Pulcherrima', style: 'Forward', gender: 'female', isClassic: true },
  { id: 'Erinome', displayName: 'Erinome', style: 'Clear', gender: 'female', isClassic: true },
  { id: 'Gacrux', displayName: 'Gacrux', style: 'Mature', gender: 'female', isClassic: true },
  { id: 'Puck', displayName: 'Puck', style: 'Upbeat', gender: 'male', isClassic: true },
  { id: 'Charon', displayName: 'Charon', style: 'Informative', gender: 'male', isClassic: true },
  { id: 'Fenrir', displayName: 'Fenrir', style: 'Excitable', gender: 'male', isClassic: true },
  { id: 'Orus', displayName: 'Orus', style: 'Firm', gender: 'male', isClassic: true },
  { id: 'Enceladus', displayName: 'Enceladus', style: 'Breathy', gender: 'male', isClassic: true },
  { id: 'Iapetus', displayName: 'Iapetus', style: 'Clear', gender: 'male', isClassic: true },
  { id: 'Umbriel', displayName: 'Umbriel', style: 'Easy-going', gender: 'male', isClassic: true },
  { id: 'Algieba', displayName: 'Algieba', style: 'Smooth', gender: 'male', isClassic: true },
  { id: 'Algenib', displayName: 'Algenib', style: 'Gravelly', gender: 'male', isClassic: true },
  { id: 'Rasalgethi', displayName: 'Rasalgethi', style: 'Informative', gender: 'male', isClassic: true },
  { id: 'Alnilam', displayName: 'Alnilam', style: 'Firm', gender: 'male', isClassic: true },
  { id: 'Schedar', displayName: 'Schedar', style: 'Even', gender: 'male', isClassic: true },
  { id: 'Achird', displayName: 'Achird', style: 'Friendly', gender: 'male', isClassic: true },
  { id: 'Zubenelgenubi', displayName: 'Zubenelgenubi', style: 'Casual', gender: 'male', isClassic: true },
  { id: 'Sadachbia', displayName: 'Sadachbia', style: 'Lively', gender: 'male', isClassic: true },
  { id: 'Sadaltager', displayName: 'Sadaltager', style: 'Knowledgeable', gender: 'male', isClassic: true },
];

/**
 * Combina las 30 voces clásicas con el catálogo extendido obtenido de la API,
 * preservando las clásicas primero y evitando duplicados por ID.
 */
export function mergeVoiceCatalog(extendedVoices: PrebuiltVoiceInfo[]): VoiceCatalogEntry[] {
  const seen = new Set<string>();
  const merged: VoiceCatalogEntry[] = [];

  for (const classic of CLASSIC_VOICES) {
    seen.add(classic.id.toLowerCase());
    merged.push(classic);
  }

  for (const v of extendedVoices) {
    const id = v.id ?? v.key ?? v.displayName;
    if (!id) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    merged.push({
      id,
      displayName: v.displayName || id,
      style: v.persona || v.description || '',
      gender: v.gender,
      languageCode: v.languageCode,
      accent: v.accent,
      persona: v.persona,
      pitch: v.pitch,
      description: v.description,
      isClassic: false,
    });
  }

  return merged;
}
