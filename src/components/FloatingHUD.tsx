import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  Settings,
  User,
  Maximize2,
  Frame,
  Activity,
  Cpu,
  Wrench,
  Volume2,
  Eye,
  EyeOff,
  RefreshCw,
  Sparkles,
  ShieldCheck,
  Music,
  Pause,
  SkipForward,
  AlertCircle,
  Square,
} from 'lucide-react';
import { useClickThrough } from '../hooks/useClickThrough.js';
import { soundFxService } from '../domain/audio/SoundFxService.js';
import { clickThroughService } from '../services/desktop/ClickThroughService.js';
import { useSessionStore } from '../stores/useSessionStore.js';
import { useAudioStore } from '../stores/useAudioStore.js';
import { useSettingsStore } from '../stores/useSettingsStore.js';
import { useCompanionStore } from '../stores/useCompanionStore.js';
import { electronBridge } from '../services/desktop/ElectronBridge.js';
import { windowsMediaService } from '../domain/media/WindowsMediaService.js';

export interface FloatingHUDProps {
  isConnected?: boolean;
  isConnecting?: boolean;
  isMuted?: boolean;
  isCameraActive?: boolean;
  isSolidBackdrop?: boolean;
  modelId?: string;
  voiceName?: string;
  isSpeaking?: boolean;
  isListening?: boolean;
  activeToolName?: string | null;
  onToggleConnection?: () => void;
  onToggleMute?: () => void;
  onToggleCamera?: () => void;
  onToggleBackdrop?: () => void;
  onOpenSettings?: () => void;
  isScreenWatchActive?: boolean;
  hasScreenRegion?: boolean;
  onToggleScreenWatch?: () => void;
  onOpenRegionPicker?: () => void;
  onClearScreenRegion?: () => void;
  viewMode?: 'torso' | 'full' | string;
  onToggleViewMode?: () => void;
  isZenMode?: boolean;
  onToggleZenMode?: () => void;
  isUiVisible?: boolean;
  onWakeUi?: () => void;
  onTogglePerformanceHUD?: () => void;
  isLive2dVisible?: boolean;
  live2dModelId?: 'yanderegirl' | 'jane_doe';
  onToggleLive2d?: () => void;
  onToggleLive2dModel?: () => void;
  onInterruptVoice?: () => void;
}

/**
 * Cristi AI - Barra de Herramientas Flotante Táctica (Floating HUD v4)
 * Estilo Shadcn Dark Zinc Minimalista (Obsidian)
 * Bordes border-zinc-800, fondo bg-zinc-950/95, desenfoque backdrop-blur-md,
 * botón táctil "Detener voz", widget multimedia de Spotify, telemetría de reconexión,
 * visualizador de pensamiento y salvaguardas de C:\.
 */
export const FloatingHUD: React.FC<FloatingHUDProps> = React.memo(function FloatingHUD(props = {}) {
  // Store States
  const connectionState = useSessionStore((s) => s.connectionState);
  const reconnectAttempt = useSessionStore((s) => s.reconnectAttempt);
  const maxReconnectAttempts = useSessionStore((s) => s.maxReconnectAttempts);
  const reconnectTargetTime = useSessionStore((s) => s.reconnectTargetTime);
  const errorMessage = useSessionStore((s) => s.errorMessage);
  const storeConnected = useSessionStore((s) => s.isConnected);
  const storeConnecting = useSessionStore((s) => s.isConnecting);

  const storeMuted = useAudioStore((s) => s.isMuted);
  const toggleMute = useAudioStore((s) => s.toggleMute);

  // Companion Store
  const storeSolidBackdrop = useCompanionStore((s) => s.isSolidBackdrop);
  const toggleBackdrop = useCompanionStore((s) => s.toggleBackdrop);
  const openSettings = useSettingsStore((s) => s.handleOpenSettings);
  const storeViewMode = useCompanionStore((s) => s.viewMode);
  const toggleViewMode = useCompanionStore((s) => s.toggleViewMode);
  const storeZenMode = useCompanionStore((s) => s.isZenMode);
  const storeSpeaking = useCompanionStore((s) => s.isSpeaking);
  const storeListening = useCompanionStore((s) => s.isListening);
  const storeThinking = useCompanionStore((s) => s.isThinking);
  const thoughtText = useCompanionStore((s) => s.thoughtText);
  const isOsOperating = useCompanionStore((s) => s.isOsOperating);
  const osOperationDetails = useCompanionStore((s) => s.osOperationDetails);
  const storeActiveTool = useCompanionStore((s) => s.activeToolName);

  // Resolution
  const isConnected = props.isConnected !== undefined ? props.isConnected : storeConnected;
  const isConnecting = props.isConnecting !== undefined ? props.isConnecting : storeConnecting;
  const isMuted = props.isMuted !== undefined ? props.isMuted : storeMuted;
  const isSolidBackdrop = props.isSolidBackdrop !== undefined ? props.isSolidBackdrop : storeSolidBackdrop;
  const isSpeaking = props.isSpeaking !== undefined ? props.isSpeaking : storeSpeaking;
  const isListening = props.isListening !== undefined ? props.isListening : storeListening;
  const isThinking = storeThinking;
  const activeToolName = props.activeToolName !== undefined ? props.activeToolName : storeActiveTool;

  const onToggleConnection = props.onToggleConnection;
  const onToggleMute = props.onToggleMute || toggleMute;
  const onToggleBackdrop = props.onToggleBackdrop || toggleBackdrop;
  const onOpenSettings = props.onOpenSettings || openSettings;
  const viewMode = props.viewMode !== undefined ? props.viewMode : storeViewMode;
  const onToggleViewMode = props.onToggleViewMode || toggleViewMode;
  const isZenMode = props.isZenMode !== undefined ? props.isZenMode : storeZenMode;
  const onWakeUi = props.onWakeUi;
  const onTogglePerformanceHUD = props.onTogglePerformanceHUD;
  const isLive2dVisible = props.isLive2dVisible !== false;

  // Local UI State
  const dockRef = useRef<HTMLDivElement>(null);
  const [, setIsHovered] = useState(false);
  const [reconnectCountdown, setReconnectCountdown] = useState<string>('0.0');

  // Spotify Media widget state
  const [mediaTrack, setMediaTrack] = useState<{ isPlaying: boolean; title: string | null; artist: string | null } | null>(null);

  const { interactiveProps } = useClickThrough();

  // Reconnection Countdown ticker
  useEffect(() => {
    if (connectionState !== 'RECONNECTING' || !reconnectTargetTime) return;
    const interval = setInterval(() => {
      const remainingMs = Math.max(0, reconnectTargetTime - Date.now());
      setReconnectCountdown((remainingMs / 1000).toFixed(1));
    }, 100);
    return () => clearInterval(interval);
  }, [connectionState, reconnectTargetTime]);

  // Media Player polling (3s)
  useEffect(() => {
    let mounted = true;
    const checkMedia = async () => {
      try {
        const res = await windowsMediaService.getStatus();
        if (mounted && res.status === 'success' && res.data) {
          const d = res.data as any;
          if (d.isPlaying && d.title) {
            setMediaTrack({ isPlaying: true, title: d.title, artist: d.artist || 'Spotify' });
          } else {
            setMediaTrack(null);
          }
        }
      } catch (_) {}
    };
    void checkMedia();
    const interval = setInterval(checkMedia, 3000);
    return () => {
      mounted = false;
      clearInterval(interval);
    };
  }, []);

  // Hitbox synchronization with Electron
  useEffect(() => {
    if (isZenMode) {
      clickThroughService.unregisterHitbox('hud');
      return;
    }

    const syncHitbox = () => {
      const rect = dockRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      clickThroughService.registerHitbox('hud', {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    };
    const frame = requestAnimationFrame(syncHitbox);
    window.addEventListener('resize', syncHitbox, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', syncHitbox);
    };
  }, [isZenMode]);

  if (isZenMode) return null;

  const handleConnectionClick = () => {
    soundFxService.playClick();
    if (isConnected) {
      soundFxService.playDisconnect();
    } else {
      soundFxService.playConnect();
    }
    onToggleConnection?.();
  };

  const handleMuteClick = () => {
    soundFxService.playMuteToggle(!isMuted);
    onToggleMute?.();
  };

  const handleTelemetryClick = () => {
    soundFxService.playClick();
    if (onTogglePerformanceHUD) {
      onTogglePerformanceHUD();
    } else {
      void electronBridge.openTelemetryWindow();
    }
  };

  const handleSettingsClick = () => {
    soundFxService.playMenuOpen();
    onOpenSettings?.();
  };

  const hasActiveLiveSessionState = Boolean(
    isConnecting ||
    connectionState === 'RECONNECTING' ||
    connectionState === 'ERROR' ||
    activeToolName ||
    isOsOperating ||
    isThinking ||
    isSpeaking ||
    isListening
  );

  return (
    <>
      {/* Barra de Herramientas Principal Flotante (Dock) */}
      <div
        className="fixed bottom-5 left-1/2 -translate-x-1/2 flex flex-col items-center gap-1.5 z-[99] select-none opacity-100 transition-opacity duration-200"
        {...interactiveProps}
        onMouseEnter={() => {
          setIsHovered(true);
          onWakeUi?.();
          interactiveProps.onMouseEnter?.();
        }}
        onMouseLeave={() => {
          setIsHovered(false);
          interactiveProps.onMouseLeave?.();
        }}
      >
        {/* Micro-Tarjeta de Spotify Activo */}
        {mediaTrack?.isPlaying && (
          <div className="flex items-center gap-2.5 px-3 py-1 rounded-sm bg-zinc-950/95 backdrop-blur-md border border-emerald-900/60 text-zinc-300 font-mono text-[11px] shadow-2xl animate-in fade-in slide-in-from-bottom-2 duration-200">
            <Music size={11} className="text-emerald-400 animate-pulse" />
            <span className="text-zinc-400 text-[10px] uppercase">SPOTIFY:</span>
            <span className="text-emerald-300 font-medium truncate max-w-[200px]">{mediaTrack.title}</span>
            <span className="text-zinc-500 text-[10px]">· {mediaTrack.artist}</span>
            <div className="flex items-center gap-1 pl-1 border-l border-zinc-800">
              <button
                type="button"
                onClick={() => void windowsMediaService.control('play_pause')}
                className="p-0.5 hover:text-white transition-colors cursor-pointer"
                title="Pausar / Reanudar"
              >
                <Pause size={10} />
              </button>
              <button
                type="button"
                onClick={() => void windowsMediaService.control('next')}
                className="p-0.5 hover:text-white transition-colors cursor-pointer"
                title="Siguiente pista"
              >
                <SkipForward size={10} />
              </button>
            </div>
          </div>
        )}

        {/* Indicadores Dinámicos de Estado de Sesión en Vivo */}
        {hasActiveLiveSessionState && (
          <div
            className="flex items-center gap-2 px-2.5 py-1 rounded-sm bg-zinc-950/95 backdrop-blur-md border border-zinc-800 text-zinc-300 font-mono text-[11px] shadow-xl animate-in fade-in slide-in-from-bottom-1 duration-200 flex-wrap justify-center max-w-xl"
          >
            {/* 1. Estado Reconectando con Jitter */}
            {connectionState === 'RECONNECTING' && (
              <div className="flex items-center gap-1.5 text-amber-400 font-medium animate-pulse">
                <div className="w-2 h-2 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />
                <span>RECONECTANDO EN {reconnectCountdown}s (#{reconnectAttempt}/{maxReconnectAttempts})</span>
              </div>
            )}

            {/* 2. Estado Conectando */}
            {isConnecting && connectionState !== 'RECONNECTING' && (
              <div className="flex items-center gap-1.5 text-amber-400 font-medium">
                <div className="w-2 h-2 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />
                <span>ENLAZANDO...</span>
              </div>
            )}

            {/* 3. Estado Error con Tooltip */}
            {connectionState === 'ERROR' && (
              <div className="flex items-center gap-1.5 text-rose-400 font-medium" title={errorMessage || 'Fallo de enlace'}>
                <AlertCircle size={11} className="text-rose-400" />
                <span>FALLO DE SESIÓN</span>
              </div>
            )}

            {/* 4. Operación del SO en C:\ & Salvaguardas */}
            {isOsOperating && (
              <div className="flex items-center gap-1.5 text-amber-300 font-medium bg-amber-950/30 px-1.5 py-0.5 rounded border border-amber-800/50">
                <Cpu size={10} className="text-amber-400 animate-spin" />
                <span>{osOperationDetails || 'C:\\ Acceso Activo'}</span>
                <span className="text-[9px] text-emerald-400 flex items-center gap-0.5">
                  <ShieldCheck size={9} /> PROTEGIDO
                </span>
              </div>
            )}

            {/* 5. Tool Call */}
            {activeToolName && !isOsOperating && (
              <div className="flex items-center gap-1.5 text-purple-300 font-medium">
                <Wrench size={11} className="animate-spin text-purple-400" />
                <span className="uppercase">TOOL: {activeToolName}</span>
              </div>
            )}

            {/* 6. Pensamiento en Vivo (Extended Thinking) */}
            {isThinking && !activeToolName && !isSpeaking && (
              <div
                className="flex items-center gap-1.5 text-violet-300 font-medium bg-violet-950/30 px-1.5 py-0.5 rounded border border-violet-800/50"
                title={thoughtText ? `Pensamiento: ${thoughtText}` : 'Razonando profundamente'}
              >
                <Sparkles size={11} className="animate-spin text-violet-400" />
                <span>{thoughtText ? `PENSANDO: "${thoughtText.slice(-35)}"` : 'PENSANDO...'}</span>
              </div>
            )}

            {/* 7. Hablando / Escuchando */}
            {isSpeaking && !activeToolName && (
              <div className="flex items-center gap-1.5 text-cyan-300 font-medium">
                <Volume2 size={11} className="animate-pulse text-cyan-400" />
                <span>HABLANDO</span>
              </div>
            )}

            {isListening && !isSpeaking && !activeToolName && !isThinking && (
              <div className="flex items-center gap-1.5 text-emerald-300 font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span>ESCUCHANDO</span>
              </div>
            )}
          </div>
        )}

        <div
          ref={dockRef}
          className="flex items-center gap-1 px-2 py-1.5 rounded-sm bg-zinc-950/95 backdrop-blur-md border border-zinc-800 shadow-2xl font-mono text-xs"
        >
          {/* Botón Maestro: 5 Estados de Conexión */}
          <button
            type="button"
            onClick={handleConnectionClick}
            disabled={isConnecting && connectionState !== 'ERROR'}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono font-medium rounded-sm border transition-colors cursor-pointer ${
              isConnected
                ? 'bg-zinc-800 text-emerald-300 border-emerald-700/60 hover:bg-zinc-700'
                : connectionState === 'RECONNECTING'
                ? 'bg-zinc-900 text-amber-400 border-amber-600/80 hover:bg-zinc-800'
                : connectionState === 'ERROR'
                ? 'bg-rose-950/80 text-rose-300 border-rose-700/80 hover:bg-rose-900'
                : isConnecting
                ? 'bg-zinc-900 text-amber-300 border-zinc-700'
                : 'bg-zinc-100 text-zinc-950 border-zinc-300 hover:bg-white'
            }`}
            title={
              isConnected
                ? 'Desconectar llamada en vivo'
                : connectionState === 'RECONNECTING'
                ? `Reconectando en ${reconnectCountdown}s... Clic para forzar llamada`
                : connectionState === 'ERROR'
                ? `Error: ${errorMessage || 'Fallo de enlace'}. Haz clic para reintentar`
                : 'Iniciar llamada con Cristi en vivo'
            }
          >
            {isConnected ? (
              <>
                <PhoneOff size={13} />
                <span>DESCONECTAR</span>
              </>
            ) : connectionState === 'RECONNECTING' ? (
              <>
                <div className="w-2.5 h-2.5 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />
                <span>REINTENTANDO...</span>
              </>
            ) : connectionState === 'ERROR' ? (
              <>
                <AlertCircle size={13} />
                <span>REINTENTAR</span>
              </>
            ) : isConnecting ? (
              <>
                <div className="w-2.5 h-2.5 border-2 border-zinc-900 border-t-transparent rounded-full animate-spin" />
                <span>ENLAZANDO...</span>
              </>
            ) : (
              <>
                <PhoneCall size={13} />
                <span>HABLAR EN VIVO</span>
              </>
            )}
          </button>

          {/* Botón Táctil: Detener Voz de Cristi (visible prominentemente cuando Cristi habla) */}
          {isSpeaking && (
            <button
              type="button"
              onClick={() => {
                soundFxService.playClick();
                props.onInterruptVoice?.();
              }}
              className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-mono font-medium rounded-sm bg-rose-600/90 hover:bg-rose-600 text-white border border-rose-500 shadow-md animate-pulse cursor-pointer shrink-0"
              title="Detener la voz de Cristi de inmediato"
            >
              <Square size={11} fill="currentColor" />
              <span>DETENER VOZ</span>
            </button>
          )}

          <div className="w-px h-5 bg-zinc-800 mx-1" />

          {/* Micrófono / Silenciar */}
          <button
            type="button"
            onClick={handleMuteClick}
            className={`p-1.5 rounded-sm border transition-colors cursor-pointer ${
              isMuted
                ? 'bg-rose-950/60 text-rose-300 border-rose-800'
                : 'bg-zinc-900/60 text-zinc-400 border-zinc-800 hover:bg-zinc-800 hover:text-zinc-200'
            }`}
            title={isMuted ? 'Activar micrófono' : 'Silenciar micrófono'}
          >
            {isMuted ? <MicOff size={13} /> : <Mic size={13} />}
          </button>

          <div className="w-px h-5 bg-zinc-800 mx-1" />

          {isLive2dVisible && (
            <>
              {/* Encuadre de Vista (Torso / Completo) */}
              <button
                type="button"
                onClick={() => {
                  soundFxService.playClick();
                  onToggleViewMode?.();
                }}
                className="p-1.5 rounded-sm border bg-zinc-900/60 text-zinc-400 border-zinc-800 hover:bg-zinc-800 hover:text-zinc-200 transition-colors cursor-pointer"
                title={`Encuadre: ${viewMode === 'torso' ? 'Torso' : 'Completo'}`}
              >
                {viewMode === 'torso' ? <User size={13} /> : <Maximize2 size={13} />}
              </button>

              {/* Lluvia Matrix / Transparente */}
              <button
                type="button"
                onClick={onToggleBackdrop}
                className={`p-1.5 rounded-sm border transition-colors cursor-pointer ${
                  isSolidBackdrop
                    ? 'bg-zinc-800 text-white border-zinc-600 shadow-sm'
                    : 'bg-zinc-900/60 text-zinc-400 border-zinc-800 hover:bg-zinc-800 hover:text-zinc-200'
                }`}
                title={isSolidBackdrop ? 'Lluvia Matrix activa (clic para modo transparente)' : 'Modo transparente activo (clic para Lluvia Matrix)'}
              >
                <Frame size={13} />
              </button>

              {/* Alternar Modelo Live2D */}
              <button
                type="button"
                onClick={() => {
                  soundFxService.playClick();
                  props.onToggleLive2dModel?.();
                }}
                className="p-1.5 rounded-sm border bg-zinc-900/60 text-zinc-400 border-zinc-800 hover:bg-zinc-800 hover:text-zinc-200 transition-colors cursor-pointer"
                title={`Cambiar modelo Live2D (Actual: ${props.live2dModelId === 'jane_doe' ? 'Jane Doe' : 'YandereGirl'})`}
              >
                <RefreshCw size={13} />
              </button>
            </>
          )}

          {/* Visibilidad de Live2D */}
          <button
            type="button"
            onClick={() => {
              soundFxService.playClick();
              props.onToggleLive2d?.();
            }}
            className="p-1.5 rounded-sm border bg-zinc-900/60 text-zinc-400 border-zinc-800 hover:bg-zinc-800 hover:text-zinc-200 transition-colors cursor-pointer"
            title={isLive2dVisible ? 'Ocultar y suspender Live2D' : 'Mostrar Live2D'}
          >
            {isLive2dVisible ? <EyeOff size={13} /> : <Eye size={13} />}
          </button>

          {/* Telemetría & Rendimiento (F3 / Launcher) */}
          <button
            type="button"
            onClick={handleTelemetryClick}
            className="p-1.5 rounded-sm border bg-zinc-900/60 text-zinc-400 border-zinc-800 hover:bg-zinc-800 hover:text-zinc-200 transition-colors cursor-pointer"
            title="Telemetría y Rendimiento en Tiempo Real (F3)"
          >
            <Activity size={13} />
          </button>

          {/* Panel de Ajustes */}
          <button
            type="button"
            onClick={handleSettingsClick}
            className="p-1.5 rounded-sm border bg-zinc-900/60 text-zinc-400 border-zinc-800 hover:bg-zinc-800 hover:text-zinc-200 transition-colors cursor-pointer"
            title="Abrir Panel de Configuración"
          >
            <Settings size={13} />
          </button>
        </div>
      </div>
    </>
  );
});

export default FloatingHUD;
