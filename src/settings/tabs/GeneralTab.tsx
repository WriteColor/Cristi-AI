import { electronBridge } from '../../services/desktop/ElectronBridge';
import { toastService } from '../../infrastructure/notifications/toastService';
import React, { useEffect } from 'react';
import {
  Key,
  Cpu,
  Sliders,
  RotateCcw,
  ExternalLink,
  Eye,
  EyeOff,
  Sparkles,
  CheckCircle2,
  FileCode,
  Folder,
  AppWindow,
  RefreshCw
} from 'lucide-react';
import { useSettingsStore } from '@/stores/useSettingsStore';
import { useVisionStore } from '../../stores/useVisionStore.js';
import { GEMINI_MODELS_LIST, SYSTEM_PERSONA_PROMPT } from '../../config/models.js';
import { soundFxService } from '../../domain/audio/SoundFxService.js';

export const GeneralTab: React.FC = () => {
  const hasCredential = useSettingsStore(s => s.config.hasGeminiCredential);
  const apiKey = useSettingsStore((s) => s.apiKey);
  const showApiKey = useSettingsStore((s) => s.showApiKey);
  const modelId = useSettingsStore((s) => s.modelId);
  const temperature = useSettingsStore((s) => s.temperature);
  const systemPrompt = useSettingsStore((s) => s.systemPrompt);
  const workspacePath = useSettingsStore((s) => s.config.workspacePath);
  const setField = useSettingsStore((s) => s.setField);

  // Vision store state and actions for capturable windows
  const availableWindows = useVisionStore(s => s.availableWindows);
  const targetWindowId = useVisionStore(s => s.targetWindowId);
  const setTargetWindow = useVisionStore(s => s.setTargetWindow);
  const setCaptureMode = useVisionStore(s => s.setCaptureMode);
  const refreshSources = useVisionStore(s => s.refreshSources);

  useEffect(() => {
    refreshSources().catch(() => {});
  }, [refreshSources]);

  const handleSelectWorkspace = async () => {
    soundFxService.playClick();
    try {
      const res = await electronBridge.approveWorkspace();
      if (res?.success && res.path) {
        useSettingsStore.getState().updateConfig({ workspacePath: res.path });
        toastService.info('Workspace autorizado para esta sesión.', res.path);
      }
    } catch (error) {
      toastService.error(String(error));
    }
  };

  const isDefaultPrompt = systemPrompt.trim() === SYSTEM_PERSONA_PROMPT.trim();

  return (
    <div className="flex-1 overflow-y-auto space-y-5 pr-1 flex flex-col">
      {/* Encabezado */}
      <div>
        <h2 className="text-sm font-semibold font-mono uppercase tracking-wider text-zinc-100">
          Cerebro & Modelo de Inteligencia Artificial
        </h2>
        <p className="text-xs text-zinc-400 mt-0.5">
          Conexión directa con Google Gemini Multimodal Live API en tiempo real y prompt maestro unificado.
        </p>
      </div>

      {/* Workspace Principal del Proyecto */}
      <div className="border border-zinc-800 bg-zinc-900/40 p-4 rounded-sm flex flex-col gap-2.5">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Folder size={15} className="text-cyan-400" />
            <h3 className="text-xs font-mono font-semibold text-zinc-100 uppercase tracking-wide">
              Workspace Principal del Proyecto
            </h3>
          </div>
          <button
            type="button"
            className="flex items-center gap-1.5 text-xs font-mono px-3 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 hover:border-zinc-600 text-zinc-200 rounded transition-colors cursor-pointer"
            onClick={handleSelectWorkspace}
          >
            <Folder size={13} />
            <span>Seleccionar carpeta</span>
          </button>
        </div>
        <p className="text-[11px] text-zinc-400">
          Carpeta de trabajo autorizada para lectura, creación y manipulación de archivos por las herramientas de Cristi.
        </p>
        <div className="p-2.5 bg-zinc-950/80 border border-zinc-800 rounded font-mono text-[11px] break-all flex items-center justify-between">
          <div className="min-w-0 flex-1 mr-2">
            <span className="text-zinc-500 font-bold uppercase mr-2">Ruta autorizada:</span>
            <span className={workspacePath ? 'text-emerald-400' : 'text-zinc-500'}>
              {workspacePath || 'Directorio del proyecto por defecto'}
            </span>
          </div>
          {workspacePath && (
            <span className="shrink-0 text-[9px] font-mono text-emerald-400/90 bg-emerald-950/50 border border-emerald-900/50 px-2 py-0.5 rounded">
              ACTIVO
            </span>
          )}
        </div>
      </div>

      {/* Controles Principales en Columnas Horizontales */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* API Key Cristi AI */}
        <div className="space-y-1.5 border border-zinc-800 bg-zinc-900/40 p-3.5 rounded-sm">
          <div className="flex items-center justify-between">
            <label className="text-xs font-mono font-medium text-zinc-200 flex items-center gap-1.5">
              <Key size={13} className="text-zinc-400" />
              API Key (Cristi AI)
            </label>
            <a
              href="https://aistudio.google.com/app/apikey"
              target="_blank"
              rel="noreferrer"
              className="text-[11px] font-mono text-zinc-400 hover:text-zinc-200 underline flex items-center gap-1"
            >
              Obtener <ExternalLink size={10} />
            </a>
          </div>
          <div className="relative">
            <input
              type={showApiKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(e) => setField('apiKey', e.target.value)}
              placeholder={hasCredential ? 'Credencial guardada.' : 'Pega aquí tu API Key...'}
              className="w-full px-3 py-1.5 text-xs font-mono bg-zinc-950 border border-zinc-700 text-zinc-200 rounded-sm focus:outline-none focus:border-zinc-500"
            />
            <button
              type="button"
              onClick={() => setField('showApiKey', !showApiKey)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200"
              title={showApiKey ? 'Ocultar clave' : 'Mostrar clave'}
            >
              {showApiKey ? <EyeOff size={13} /> : <Eye size={13} />}
            </button>
          </div>
        </div>

        {/* Modelo de IA */}
        <div className="space-y-1.5 border border-zinc-800 bg-zinc-900/40 p-3.5 rounded-sm">
          <label className="text-xs font-mono font-medium text-zinc-200 flex items-center gap-1.5">
            <Cpu size={13} className="text-zinc-400" />
            Modelo Activo de Gemini Live
          </label>
          <select
            value={modelId}
            onChange={(e) => setField('modelId', e.target.value)}
            className="w-full px-3 py-1.5 text-xs font-mono bg-zinc-950 border border-zinc-700 text-zinc-200 rounded-sm focus:outline-none focus:border-zinc-500"
          >
            {GEMINI_MODELS_LIST.map((m: any) => (
              <option key={m.id} value={m.id}>
                {m.name || m.displayName} — {m.badge || m.latency}
              </option>
            ))}
          </select>
          {modelId === 'gemini-3.8-live-extended-thinking' && (
            <p className="text-[10px] text-violet-400 font-mono mt-1 flex items-center gap-1">
              <Sparkles size={11} /> Razonamiento extendido con pensamientos audibles e internos.
            </p>
          )}
          {modelId === 'gemini-3.8-live' && (
            <p className="text-[10px] text-emerald-400 font-mono mt-1">
              ⚡ Ultra baja latencia SOTA con streaming directo y VAD de alta sensibilidad.
            </p>
          )}
          {modelId === 'gemini-3.1-flash-live-preview' && (
            <p className="text-[10px] text-sky-400 font-mono mt-1">
              Estándar multimodal con transcripción bidireccional y clarificación activa.
            </p>
          )}
          {modelId === 'gemini-2.5-flash-native-audio-preview-12-2025' && (
            <p className="text-[10px] text-zinc-400 font-mono mt-1">
              Edición de audio nativo con prompt anti-conjetura reforzado.
            </p>
          )}
        </div>

        {/* Temperatura */}
        <div className="space-y-2 border border-zinc-800 bg-zinc-900/40 p-3.5 rounded-sm">
          <div className="flex items-center justify-between text-xs font-mono">
            <span className="text-zinc-200 flex items-center gap-1.5">
              <Sliders size={13} className="text-zinc-400" />
              Temperatura: {temperature}
            </span>
            <span className="text-zinc-400 text-[11px]">
              {temperature < 0.4 ? 'Analítico' : temperature > 0.8 ? 'Afectuoso' : 'Equilibrado'}
            </span>
          </div>
          <input
            type="range"
            min="0.1"
            max="1.2"
            step="0.05"
            value={temperature}
            onChange={(e) => setField('temperature', parseFloat(e.target.value))}
            className="w-full accent-zinc-200 cursor-pointer"
          />
        </div>
      </div>

      {/* Visión y GPU */}
      <div className="flex flex-col gap-3 border border-zinc-800 bg-zinc-900/40 p-4 rounded-sm">
        <h3 className="text-xs font-mono font-semibold text-zinc-100 uppercase tracking-wide flex items-center gap-2">
          <Eye size={14} className="text-emerald-400" />
          Configuración de Visión y GPU
        </h3>
        <p className="text-[11px] text-zinc-400">
          Activa o desactiva modelos locales de visión para ahorrar GPU. La cámara se apagará tras 5 minutos de inactividad.
        </p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <label className="flex items-center gap-2 text-xs font-mono text-zinc-300">
            <input
              type="checkbox"
              checked={useSettingsStore(s => s.visionFaceDetection)}
              onChange={(e) => setField('visionFaceDetection', e.target.checked)}
              className="accent-emerald-500"
            />
            Detección de Rostro (Bajo)
          </label>
          <label className="flex items-center gap-2 text-xs font-mono text-zinc-300">
            <input
              type="checkbox"
              checked={useSettingsStore(s => s.visionExpressions)}
              onChange={(e) => setField('visionExpressions', e.target.checked)}
              className="accent-emerald-500"
            />
            Expresiones (Medio)
          </label>
          <label className="flex items-center gap-2 text-xs font-mono text-zinc-300">
            <input
              type="checkbox"
              checked={useSettingsStore(s => s.visionObjectDetection)}
              onChange={(e) => setField('visionObjectDetection', e.target.checked)}
              className="accent-emerald-500"
            />
            Reconocimiento Objetos (Alto)
          </label>
        </div>
      </div>

      {/* Aplicaciones Capturables para Compartir Pantalla */}
      <div className="flex flex-col gap-3 border border-zinc-800 bg-zinc-900/40 p-4 rounded-sm">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AppWindow size={15} className="text-cyan-400" />
            <h3 className="text-xs font-mono font-semibold text-zinc-100 uppercase tracking-wide">
              Aplicaciones Capturables para Compartir Pantalla
            </h3>
          </div>
          <button
            type="button"
            onClick={async () => {
              soundFxService.playClick();
              await refreshSources();
              toastService.info('Ventanas actualizadas', 'Lista de aplicaciones recargada');
            }}
            className="flex items-center gap-1.5 text-[10px] font-mono px-2 py-1 rounded bg-zinc-950 border border-zinc-800 hover:border-zinc-700 hover:bg-zinc-900 text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer"
          >
            <RefreshCw size={11} />
            <span>Refrescar ventanas</span>
          </button>
        </div>

        <p className="text-[11px] text-zinc-400">
          Selecciona una aplicación abierta en tu sistema para enfocar la visión de Cristi exclusivamente en esa ventana.
        </p>

        {availableWindows.length === 0 ? (
          <div className="p-3 text-center border border-dashed border-zinc-800 rounded bg-zinc-950/30 text-zinc-500 text-[11px] font-mono">
            No se detectaron ventanas capturables abiertas o están minimizadas. Haz clic en "Refrescar ventanas" para escanear de nuevo.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-60 overflow-y-auto pr-1">
            {availableWindows.map((win) => {
              const isSelected = targetWindowId === win.id;
              return (
                <button
                  key={win.id}
                  type="button"
                  onClick={() => {
                    soundFxService.playClick();
                    if (isSelected) {
                      setTargetWindow(null, null);
                      toastService.info('Modo ventana cancelado', 'Volviendo a pantalla completa');
                    } else {
                      setTargetWindow(win.id, win.title);
                      setCaptureMode('window');
                      toastService.info('Ventana enfocada', win.title);
                    }
                  }}
                  className={`flex items-center gap-2.5 p-2 rounded text-left transition-all border cursor-pointer ${
                    isSelected
                      ? 'bg-cyan-950/40 border-cyan-700/60 text-cyan-200 shadow-[0_0_10px_rgba(6,182,212,0.15)]'
                      : 'bg-zinc-950/60 border-zinc-800/80 hover:border-zinc-700 hover:bg-zinc-900/60 text-zinc-300'
                  }`}
                >
                  {win.thumbnail ? (
                    <img
                      src={win.thumbnail}
                      alt={win.title}
                      className="w-7 h-7 rounded shrink-0 object-contain bg-zinc-900 border border-zinc-800 p-0.5"
                    />
                  ) : (
                    <div className="w-7 h-7 rounded shrink-0 bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-500">
                      <AppWindow size={14} />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <span className="text-[11px] font-mono font-medium block truncate" title={win.title}>
                      {win.title}
                    </span>
                    <span className="text-[9px] font-mono text-zinc-500 block truncate">
                      {win.id}
                    </span>
                  </div>
                  {isSelected && (
                    <CheckCircle2 size={13} className="text-cyan-400 shrink-0" />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Único Prompt Maestro del Sistema (Totalmente Customizable y Persistente) */}
      <div className="flex flex-col flex-1 min-h-[260px] gap-2.5 border border-zinc-800 bg-zinc-900/40 p-4 rounded-sm">
        <div className="flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <FileCode size={14} className="text-rose-400" />
            <label className="text-xs font-mono font-semibold text-zinc-100 uppercase tracking-wide">
              Prompt Maestro del Sistema (Directiva Única)
            </label>
            <span className={`text-[10px] font-mono px-2 py-0.5 rounded-full flex items-center gap-1 ${
              isDefaultPrompt
                ? 'bg-rose-950/60 text-rose-300 border border-rose-800/40'
                : 'bg-emerald-950/60 text-emerald-300 border border-emerald-800/40'
            }`}>
              {isDefaultPrompt ? <Sparkles size={10} /> : <CheckCircle2 size={10} />}
              {isDefaultPrompt ? 'Cadencia Auditada (Predeterminado)' : 'Personalizado'}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-[11px] font-mono text-zinc-500">
              {systemPrompt.length} caracteres
            </span>
            <button
              type="button"
              onClick={() => {
                soundFxService.playClick();
                setField('systemPrompt', SYSTEM_PERSONA_PROMPT);
                toastService.info('Prompt Maestro', 'Restaurado al prompt oficial predeterminado.');
              }}
              className="flex items-center gap-1.5 text-[11px] font-mono text-zinc-400 hover:text-zinc-200 border border-zinc-700/60 hover:border-zinc-600 bg-zinc-950 px-2.5 py-1 rounded transition-colors cursor-pointer"
              title="Restaurar prompt maestro oficial predeterminado"
            >
              <RotateCcw size={11} />
              <span>Restablecer Maestro</span>
            </button>
          </div>
        </div>

        <p className="text-[11px] text-zinc-400 shrink-0 leading-relaxed">
          Este es el único prompt maestro que gobierna a Cristi en todas las llamadas y modelos. Define su tono sensual y cariñoso, cadencia continua, herramientas y normas. Cualquier cambio que realices aquí se guarda automáticamente y persiste entre reinicios.
        </p>

        <div className="flex flex-col flex-1 min-h-[160px]">
          <textarea
            value={systemPrompt}
            onChange={(e) => setField('systemPrompt', e.target.value)}
            spellCheck={false}
            className="flex-1 min-h-[160px] w-full p-3 text-xs font-mono bg-zinc-950/90 border border-zinc-700 text-zinc-200 rounded-sm focus:outline-none focus:border-rose-500/70 leading-relaxed resize-none shadow-inner"
            placeholder="Escribe aquí las directivas del Prompt Maestro de Cristi..."
          />
        </div>
      </div>
    </div>
  );
};

export default GeneralTab;
