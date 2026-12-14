import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { PrebuiltVoiceInfo, VoiceQuery } from './GeminiLiveClient.js';

export interface VoiceCliOptions {
  query: VoiceQuery;
  /** Máximo de voces a imprimir (0 = todas) */
  limit: number;
  /** Guardar la muestra de audio de cada voz, si la API la incluye */
  samples: boolean;
}

const DEFAULT_LIMIT = 60;

/**
 * Interpreta los flags de `pnpm dev --list-voices`. Acepta `--clave=valor` y `--clave valor`;
 * para varios valores se separan con `|`. Ejemplo:
 *   pnpm dev --list-voices --gender=female --persona="Warm, Friendly" --lang=es-US --limit=30
 */
export function parseVoiceFlags(argv: string[]): VoiceCliOptions {
  const query: VoiceQuery = {};
  let limit = DEFAULT_LIMIT;
  let samples = false;
  const list = (v: string): string[] => v.split('|').map((s) => s.trim()).filter(Boolean);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (name === 'warm') {
      query.warmFemaleOnly = true;
      continue;
    }
    if (name === 'samples') {
      samples = true;
      continue;
    }
    const takeValue = (): string => {
      if (eq !== -1) return arg.slice(eq + 1);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        i++;
        return next;
      }
      return '';
    };
    switch (name) {
      case 'lang': query.languageCode = takeValue() || undefined; break;
      case 'gender': query.gender = list(takeValue()); break;
      case 'persona': query.persona = list(takeValue()); break;
      case 'pitch': query.pitch = list(takeValue()); break;
      case 'accent': query.accent = list(takeValue()); break;
      case 'search': query.search = takeValue() || undefined; break;
      case 'limit': {
        const n = parseInt(takeValue(), 10);
        if (Number.isFinite(n) && n >= 0) limit = n;
        break;
      }
      default: break;
    }
  }
  return { query, limit, samples };
}

export function voiceId(v: PrebuiltVoiceInfo): string {
  return v.id ?? v.key ?? v.displayName ?? '?';
}

/** Una línea por voz: id  [nombre | género | persona | tono | acento | idioma]  descripción */
export function formatVoiceLine(v: PrebuiltVoiceInfo): string {
  const id = voiceId(v);
  const meta = [
    v.displayName && v.displayName !== id ? v.displayName : '',
    v.gender,
    v.persona,
    v.pitch,
    v.accent,
    v.languageCode,
  ]
    .filter(Boolean)
    .join(' | ');
  return `${id}  [${meta}]${v.description ? `  ${v.description}` : ''}`;
}

function topCounts(voices: PrebuiltVoiceInfo[], pick: (v: PrebuiltVoiceInfo) => string | undefined, n: number): string {
  const counts = new Map<string, number>();
  for (const v of voices) {
    const value = pick(v);
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return (
    [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([k, c]) => `${k} (${c})`)
      .join(', ') || '—'
  );
}

/** Etiquetas disponibles para filtrar (el texto de persona debe coincidir exacto). */
export function formatFacets(voices: PrebuiltVoiceInfo[]): string {
  return [
    `  Géneros:  ${topCounts(voices, (v) => v.gender, 6)}`,
    `  Personas: ${topCounts(voices, (v) => v.persona, 14)}`,
    `  Tonos:    ${topCounts(voices, (v) => v.pitch, 4)}`,
    `  Idiomas:  ${topCounts(voices, (v) => v.languageCode, 8)}`,
  ].join('\n');
}

const MIME_EXT: Array<[RegExp, string]> = [
  [/wav|wave/i, 'wav'],
  [/mpeg|mp3/i, 'mp3'],
  [/ogg|opus/i, 'ogg'],
  [/flac/i, 'flac'],
  [/mp4|aac|m4a/i, 'm4a'],
  [/webm/i, 'webm'],
];

/** Guarda la muestra de audio de cada voz en `dir`. Devuelve cuántas guardó y cuántas no traían audio. */
export function saveVoiceSamples(
  voices: PrebuiltVoiceInfo[],
  dir: string
): { saved: number; withoutAudio: number; paths: string[] } {
  let saved = 0;
  let withoutAudio = 0;
  const paths: string[] = [];
  for (const v of voices) {
    if (!v.sampleAudio?.data) {
      withoutAudio++;
      continue;
    }
    if (saved === 0) mkdirSync(dir, { recursive: true });
    const ext = MIME_EXT.find(([re]) => re.test(v.sampleAudio!.mimeType))?.[1] ?? 'bin';
    const file = path.join(dir, `${voiceId(v).replace(/[^\w.-]+/g, '_')}.${ext}`);
    writeFileSync(file, Buffer.from(v.sampleAudio.data, 'base64'));
    paths.push(file);
    saved++;
  }
  return { saved, withoutAudio, paths };
}
