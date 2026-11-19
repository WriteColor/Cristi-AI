import { create } from 'zustand';
import { toastService } from '../infrastructure/notifications/toastService.js';

export interface AudioState {
  // --- Core Estado Requerido ---
  isMicMuted: boolean;
  micVolume: number;
  speakerVolume: number;
  lipSyncValue: number;
  isSynthesizing: boolean;
  activeInputDevice: string;
  activeOutputDevice: string;

  // --- Extended State ---
  isMuted: boolean; // Alias to isMicMuted
  availableAudioDevices: MediaDeviceInfo[];
  availableInputDevices: MediaDeviceInfo[];
  availableOutputDevices: MediaDeviceInfo[];
  currentAudioDeviceId: string;
  currentAudioOutputDeviceId: string;
  soundFxEnabled: boolean;
  soundFxVolume: number;

  // --- Core Acciones Requeridas ---
  setMicMuted: (isMicMuted: boolean) => void;
  toggleMicMute: () => void;
  setMicVolume: (micVolume: number) => void;
  setSpeakerVolume: (speakerVolume: number) => void;
  setVolumes: (micVolume: number, speakerVolume: number) => void;
  setLipSyncValue: (lipSyncValue: number) => void;
  setIsSynthesizing: (isSynthesizing: boolean) => void;
  setActiveInputDevice: (activeInputDevice: string) => void;
  setActiveOutputDevice: (activeOutputDevice: string) => void;
  setDevices: (activeInputDevice: string, activeOutputDevice: string) => void;

  // --- Extended Actions ---
  setIsMuted: (muted: boolean) => void;
  toggleMute: () => void;
  setAudioDevices: (devices: MediaDeviceInfo[]) => void;
  setAudioInputDevices: (devices: MediaDeviceInfo[]) => void;
  setAudioOutputDevices: (devices: MediaDeviceInfo[]) => void;
  setAudioDeviceId: (id: string) => void;
  setAudioOutputDeviceId: (id: string) => void;
  setSoundFxEnabled: (enabled: boolean) => void;
  setSoundFxVolume: (vol: number) => void;
}

const initialMicVolume = (() => {
  if (typeof window === 'undefined') return 1.0;
  try {
    const saved = localStorage.getItem('cristi_mic_volume');
    if (saved) {
      const parsed = parseFloat(saved);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  } catch {}
  return 1.0;
})();

const initialAudioDeviceId = (() => {
  if (typeof window === 'undefined') return 'default';
  try {
    const saved = localStorage.getItem('cristi_audio_device_id');
    if (saved) return saved;
  } catch {}
  return 'default';
})();

const initialAudioOutputDeviceId = (() => {
  if (typeof window === 'undefined') return 'default';
  try {
    const saved = localStorage.getItem('cristi_audio_output_device_id');
    if (saved) return saved;
  } catch {}
  return 'default';
})();

export const useAudioStore = create<AudioState>()((set, get) => ({
  // Core initial state
  isMicMuted: false,
  micVolume: initialMicVolume,
  speakerVolume: 1.0,
  lipSyncValue: 0,
  isSynthesizing: false,
  activeInputDevice: initialAudioDeviceId,
  activeOutputDevice: initialAudioOutputDeviceId,

  // Extended initial state
  isMuted: false,
  availableAudioDevices: [],
  availableInputDevices: [],
  availableOutputDevices: [],
  currentAudioDeviceId: initialAudioDeviceId,
  currentAudioOutputDeviceId: initialAudioOutputDeviceId,
  soundFxEnabled: true,
  soundFxVolume: 1.0,

  // Core Actions
  setMicMuted: (isMicMuted) => set({ isMicMuted, isMuted: isMicMuted }),
  toggleMicMute: () => {
    const next = !get().isMicMuted;
    set({ isMicMuted: next, isMuted: next });
    toastService.info(next ? 'Micrófono silenciado (Ctrl+Shift+M)' : 'Micrófono activado (Ctrl+Shift+M)');
  },
  setMicVolume: (micVolume) => {
    const clamped = Math.max(0.1, Math.min(2.5, micVolume));
    try {
      if (typeof window !== 'undefined') localStorage.setItem('cristi_mic_volume', String(clamped));
    } catch {}
    set({ micVolume: clamped });
  },
  setSpeakerVolume: (speakerVolume) => set({ speakerVolume: Math.max(0, Math.min(2, speakerVolume)) }),
  setVolumes: (micVolume, speakerVolume) => {
    const clamped = Math.max(0.1, Math.min(2.5, micVolume));
    try {
      if (typeof window !== 'undefined') localStorage.setItem('cristi_mic_volume', String(clamped));
    } catch {}
    set({
      micVolume: clamped,
      speakerVolume: Math.max(0, Math.min(2, speakerVolume)),
    });
  },
  setLipSyncValue: (lipSyncValue) => set({ lipSyncValue: Math.max(0, Math.min(1, lipSyncValue)) }),
  setIsSynthesizing: (isSynthesizing) => set({ isSynthesizing }),
  setActiveInputDevice: (activeInputDevice) => {
    try {
      if (typeof window !== 'undefined') localStorage.setItem('cristi_audio_device_id', activeInputDevice);
    } catch {}
    set({ activeInputDevice, currentAudioDeviceId: activeInputDevice });
  },
  setActiveOutputDevice: (activeOutputDevice) => {
    try {
      if (typeof window !== 'undefined') localStorage.setItem('cristi_audio_output_device_id', activeOutputDevice);
    } catch {}
    set({ activeOutputDevice, currentAudioOutputDeviceId: activeOutputDevice });
  },
  setDevices: (activeInputDevice, activeOutputDevice) => {
    try {
      if (typeof window !== 'undefined') {
        localStorage.setItem('cristi_audio_device_id', activeInputDevice);
        localStorage.setItem('cristi_audio_output_device_id', activeOutputDevice);
      }
    } catch {}
    set({
      activeInputDevice,
      activeOutputDevice,
      currentAudioDeviceId: activeInputDevice,
      currentAudioOutputDeviceId: activeOutputDevice
    });
  },

  // Extended Actions
  setIsMuted: (muted) => set({ isMuted: muted, isMicMuted: muted }),
  toggleMute: () => {
    const next = !get().isMuted;
    set({ isMuted: next, isMicMuted: next });
    toastService.info(next ? 'Micrófono silenciado (Ctrl+Shift+M)' : 'Micrófono activado (Ctrl+Shift+M)');
  },
  setAudioDevices: (devices) => set({ availableAudioDevices: devices, availableInputDevices: devices }),
  setAudioInputDevices: (devices) => set({ availableAudioDevices: devices, availableInputDevices: devices }),
  setAudioOutputDevices: (devices) => set({ availableOutputDevices: devices }),
  setAudioDeviceId: (id) => {
    try {
      if (typeof window !== 'undefined') localStorage.setItem('cristi_audio_device_id', id);
    } catch {}
    set({ currentAudioDeviceId: id, activeInputDevice: id });
  },
  setAudioOutputDeviceId: (id) => {
    try {
      if (typeof window !== 'undefined') localStorage.setItem('cristi_audio_output_device_id', id);
    } catch {}
    set({ currentAudioOutputDeviceId: id, activeOutputDevice: id });
  },
  setSoundFxEnabled: (enabled) => set({ soundFxEnabled: enabled }),
  setSoundFxVolume: (vol) => set({ soundFxVolume: Math.max(0, Math.min(2, vol)) }),
}));
