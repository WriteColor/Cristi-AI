import React, { useEffect, useState, useCallback } from 'react';
import {
  Sliders,
  VolumeX,
  Volume1,
  Volume2,
  Sparkles,
  Mic,
  Headphones,
  RefreshCw,
} from 'lucide-react';
import { useSettingsStore } from '@/stores/useSettingsStore';
import { useAudioStore } from '../../stores/useAudioStore.js';
import { GEMINI_STANDARD_VOICES } from '../../config/voices.js';
import { soundFxService } from '../../domain/audio/SoundFxService.js';

export const VoiceTab: React.FC = () => {
  const modelId = useSettingsStore((s) => s.modelId);
  const voiceName = useSettingsStore((s) => s.voiceName);
  const voiceVolume = useSettingsStore((s) => s.voiceVolume);
  const setField = useSettingsStore((s) => s.setField);

  const micVolume = useAudioStore((s) => s.micVolume);
  const setMicVolume = useAudioStore((s) => s.setMicVolume);
  const currentAudioDeviceId = useAudioStore((s) => s.currentAudioDeviceId);
  const setAudioDeviceId = useAudioStore((s) => s.setAudioDeviceId);
  const activeOutputDevice = useAudioStore((s) => s.activeOutputDevice);
  const setActiveOutputDevice = useAudioStore((s) => s.setActiveOutputDevice);
  const availableInputDevices = useAudioStore((s) => s.availableInputDevices);
  const availableOutputDevices = useAudioStore((s) => s.availableOutputDevices);
  const setAudioInputDevices = useAudioStore((s) => s.setAudioInputDevices);
  const setAudioOutputDevices = useAudioStore((s) => s.setAudioOutputDevices);

  const [isRefreshing, setIsRefreshing] = useState(false);

  const refreshDevices = useCallback(async () => {
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices) {
      setIsRefreshing(true);
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const inputs = devices.filter((d) => d.kind === 'audioinput');
        const outputs = devices.filter((d) => d.kind === 'audiooutput');
        setAudioInputDevices(inputs);
        setAudioOutputDevices(outputs);
      } catch (err) {
        console.error('Error al enumerar dispositivos de audio:', err);
      } finally {
        setTimeout(() => setIsRefreshing(false), 300);
      }
    }
  }, [setAudioInputDevices, setAudioOutputDevices]);

  useEffect(() => {
    void refreshDevices();
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', refreshDevices);
      return () => navigator.mediaDevices.removeEventListener('devicechange', refreshDevices);
    }
  }, [refreshDevices]);

  return (
    <div className="flex-1 overflow-y-auto space-y-5 pr-1">
      {/* Encabezado */}
      <div>
        <h2 className="text-sm font-semibold font-mono uppercase tracking-wider text-zinc-100 flex items-center gap-2">
          <span>Voces Femeninas Oficiales ({GEMINI_STANDARD_VOICES.length})</span>
        </h2>
        <p className="text-xs text-zinc-400 mt-0.5">
          Voces nativas de Google Gemini Live disponibles para Gemini 2.5, 3.1 y 3.8. Al cambiar la voz, la sesión se reinicia limpiamente para aplicar el nuevo timbre de forma inmediata.
        </p>
      </div>

      {/* Grid de Voces Oficiales */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        {GEMINI_STANDARD_VOICES.map((v) => {
          const isSelected = voiceName === v.name;
          return (
            <div
              key={v.name}
              onClick={() => {
                soundFxService.playClick();
                setField('voiceName', v.name);
              }}
              className={`p-3.5 border rounded-sm cursor-pointer transition-colors flex items-start justify-between gap-4 ${
                isSelected
                  ? 'bg-zinc-900 border-zinc-500 text-white shadow-sm'
                  : 'bg-zinc-900/30 border-zinc-800/80 text-zinc-300 hover:bg-zinc-900/50 hover:border-zinc-700'
              }`}
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-mono font-semibold text-zinc-100">{v.name}</span>
                  {isSelected && (
                    <span className="text-[10px] font-mono px-1.5 py-0.5 bg-zinc-800 text-emerald-300 rounded-none border border-emerald-800">
                      Activa
                    </span>
                  )}
                  {v.isRecommended && (
                    <span className="text-[10px] font-mono px-1.5 py-0.5 bg-rose-950/70 text-rose-300 rounded-none border border-rose-700/60 flex items-center gap-1">
                      <Sparkles size={10} /> Principal
                    </span>
                  )}
                  <span className="text-[10px] font-mono px-1.5 py-0.5 bg-emerald-950/70 text-emerald-300 border border-emerald-800/70">
                    Oficial (2.5, 3.1 & 3.8)
                  </span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 bg-zinc-800 text-zinc-400 rounded-none border border-zinc-700/60">
                    {v.gender}
                  </span>
                  <span className="text-[11px] font-mono text-zinc-400 truncate">
                    • {v.trait}
                  </span>
                </div>
                <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed">
                  {v.description}
                </p>
                {modelId?.includes('2.5') && !v.isUniversal && (
                  <p className="text-[11px] font-mono text-amber-400/90 mt-1.5">
                    En Gemini 2.5 se reproduce como {v.fallbackVoice}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Controles Avanzados de Audio y Parámetros */}
      <div className="border border-zinc-800 bg-zinc-900/40 p-4 rounded-sm space-y-4">
        <div className="flex items-center justify-between border-b border-zinc-800/80 pb-2">
          <span className="text-xs font-mono uppercase tracking-wider text-zinc-200 flex items-center gap-2">
            <Sliders size={14} className="text-zinc-400" />
            Parámetros Acústicos & Niveles de Audio
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Volumen Maestro */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-mono">
              <span className="text-zinc-200 flex items-center gap-1.5">
                {voiceVolume === 0 ? <VolumeX size={13} className="text-zinc-400" /> : <Volume1 size={13} className="text-zinc-400" />}
                Volumen de Respuesta: {voiceVolume}%
              </span>
              <span className="text-zinc-400 text-[11px]">
                {voiceVolume > 80 ? 'Alto' : voiceVolume > 40 ? 'Normal' : 'Atenuado'}
              </span>
            </div>
            <input
              type="range"
              min="0"
              max="100"
              step="5"
              value={voiceVolume}
              onChange={(e) => setField('voiceVolume', parseInt(e.target.value, 10))}
              className="w-full accent-zinc-200 cursor-pointer"
            />
            <span className="text-[10px] font-mono text-zinc-500 block">
              Ajusta la ganancia de salida de audio generada por la síntesis neuronal.
            </span>
          </div>

          {/* Sensibilidad / Ganancia del Micrófono */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-mono">
              <span className="text-zinc-200 flex items-center gap-1.5">
                <Mic size={13} className="text-zinc-400" />
                Ganancia de Entrada (Micrófono): {Math.round(micVolume * 100)}%
              </span>
              <span className="text-zinc-400 text-[11px]">
                {micVolume > 1.2 ? 'Amplificado' : micVolume < 0.8 ? 'Atenuado' : 'Estándar'}
              </span>
            </div>
            <input
              type="range"
              min="0.2"
              max="2.5"
              step="0.05"
              value={micVolume}
              onChange={(e) => setMicVolume(parseFloat(e.target.value))}
              className="w-full accent-emerald-400 cursor-pointer"
            />
            <span className="text-[10px] font-mono text-zinc-500 block">
              Aumenta la ganancia si tu micrófono suena bajo o Cristi no te escucha bien.
            </span>
          </div>
        </div>

        {/* Sección de Dispositivos Físicos de Audio (Entrada y Salida) */}
        <div className="pt-3 border-t border-zinc-800/80 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-mono uppercase tracking-wider text-zinc-200 flex items-center gap-2">
              <Headphones size={13} className="text-zinc-400" />
              Dispositivos de Entrada & Salida
            </span>
            <button
              type="button"
              onClick={() => {
                soundFxService.playClick();
                void refreshDevices();
              }}
              className="flex items-center gap-1.5 text-[11px] font-mono text-zinc-400 hover:text-zinc-200 transition-colors px-2.5 py-1 rounded-sm bg-zinc-900 border border-zinc-800 hover:border-zinc-700 cursor-pointer"
              title="Volver a escanear periféricos de audio conectados"
            >
              <RefreshCw size={11} className={isRefreshing ? 'animate-spin text-emerald-400' : ''} />
              <span>Detectar periféricos</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* 1. Selector de Entrada (Micrófono) - Destacado */}
            <div className="space-y-2 p-3 rounded-sm bg-zinc-950/80 border border-zinc-800 hover:border-zinc-700 transition-colors">
              <div className="flex items-center justify-between">
                <label className="text-xs font-mono text-zinc-200 flex items-center gap-1.5 font-medium">
                  <Mic size={14} className="text-emerald-400" />
                  Entrada (Micrófono)
                </label>
                <span className="text-[10px] font-mono px-1.5 py-0.5 bg-emerald-950/60 text-emerald-300 border border-emerald-800/60 rounded-none">
                  {availableInputDevices.length} detectado{availableInputDevices.length === 1 ? '' : 's'}
                </span>
              </div>
              <select
                value={currentAudioDeviceId}
                onChange={(e) => {
                  soundFxService.playClick();
                  setAudioDeviceId(e.target.value);
                }}
                className="w-full bg-zinc-900 border border-zinc-700 rounded-sm px-2.5 py-1.5 text-xs font-mono text-zinc-200 focus:outline-none focus:border-emerald-500 cursor-pointer"
              >
                <option value="default">Por defecto del sistema (Recomendado)</option>
                {availableInputDevices.map((d, idx) => (
                  <option key={d.deviceId || `input-${idx}`} value={d.deviceId}>
                    {d.label || `Micrófono ${idx + 1}`}
                  </option>
                ))}
              </select>
              <span className="text-[10px] font-mono text-zinc-500 block leading-tight">
                Cristi te escuchará a través de este micrófono. Se sincroniza en caliente en llamadas activas.
              </span>
            </div>

            {/* 2. Selector de Salida (Altavoces / Auriculares) */}
            <div className="space-y-2 p-3 rounded-sm bg-zinc-950/80 border border-zinc-800 hover:border-zinc-700 transition-colors">
              <div className="flex items-center justify-between">
                <label className="text-xs font-mono text-zinc-200 flex items-center gap-1.5 font-medium">
                  <Volume2 size={14} className="text-cyan-400" />
                  Salida (Altavoces / Auriculares)
                </label>
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] font-mono px-1.5 py-0.5 bg-cyan-950/60 text-cyan-300 border border-cyan-800/60 rounded-none">
                    {availableOutputDevices.length} detectado{availableOutputDevices.length === 1 ? '' : 's'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      soundFxService.playConnectedBleep();
                    }}
                    className="text-[10px] font-mono px-2 py-0.5 bg-zinc-800 hover:bg-zinc-700 text-cyan-300 hover:text-cyan-100 rounded-sm border border-zinc-700 transition-colors flex items-center gap-1 cursor-pointer"
                    title="Reproducir tono de prueba en el dispositivo de salida seleccionado"
                  >
                    <span>Probar</span>
                  </button>
                </div>
              </div>
              <select
                value={activeOutputDevice}
                onChange={(e) => {
                  soundFxService.playClick();
                  setActiveOutputDevice(e.target.value);
                }}
                className="w-full bg-zinc-900 border border-zinc-700 rounded-sm px-2.5 py-1.5 text-xs font-mono text-zinc-200 focus:outline-none focus:border-cyan-500 cursor-pointer"
              >
                <option value="default">Por defecto del sistema</option>
                {availableOutputDevices.map((d, idx) => (
                  <option key={d.deviceId || `output-${idx}`} value={d.deviceId}>
                    {d.label || `Salida de audio ${idx + 1}`}
                  </option>
                ))}
              </select>
              <span className="text-[10px] font-mono text-zinc-500 block leading-tight">
                Dispositivo físico donde sonará la voz de Cristi y los efectos auditivos táctiles.
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default VoiceTab;
