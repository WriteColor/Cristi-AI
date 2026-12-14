import type { Key } from 'readline';
import {
  normalizeLiveModelId,
  resolveLiveModelProfile,
  SUPPORTED_LIVE_MODELS,
} from '../gemini/models.js';
import type { PrebuiltVoiceInfo } from '../gemini/GeminiLiveClient.js';
import { CLASSIC_VOICES, mergeVoiceCatalog, VoiceCatalogEntry } from '../gemini/voices.js';

export type SettingsTab = 'model' | 'voice';

export interface SettingsListItem {
  id: string;
  title: string;
  subtitle: string;
  isActive: boolean;
  isInEnv: boolean;
  isCustom?: boolean;
}

export interface SettingsUIState {
  activeTab: SettingsTab;
  selectedIndex: number;
  searchMode: boolean;
  searchQuery: string;
  catalogLoading: boolean;
  catalogLoaded: boolean;
  catalogCount: number;
  catalogError?: string;
  statusMessage?: string;
  statusIsError?: boolean;
  items: SettingsListItem[];
}

export interface SettingsControllerCallbacks {
  getActiveValues: () => { model: string; voice: string };
  getEnvValues: () => { model: string; voice: string };
  onApply: (tab: SettingsTab, value: string) => Promise<{ ok: boolean; message: string }>;
  onFetchVoices: () => Promise<PrebuiltVoiceInfo[]>;
  onStateChange: (state: SettingsUIState) => void;
  onClose: () => void;
  onRestart: () => void;
}

function summarizeModelCapabilities(modelId: string): string {
  const p = resolveLiveModelProfile(modelId);
  if (p.isTranslateOnly) return 'Solo traducción de audio en tiempo real';
  if (p.isTranscribeOnly) return 'Solo transcripción en tiempo real';
  const tags: string[] = [];
  if (p.supportsThinkingLevel) tags.push(`Thinking (${p.allowedThinkingLevels.join('/')})`);
  else if (p.supportsThinkingBudget) tags.push('Thinking budget');
  else tags.push('Baja latencia');
  if (p.supportsContextUpdate) tags.push('Hot-swap tools');
  if (p.supportsProactiveVideo) tags.push('Proactive Video');
  if (p.supportsAffectiveDialog) tags.push('Affective Dialog');
  return tags.join(' · ');
}

function formatVoiceSubtitle(v: VoiceCatalogEntry): string {
  const parts: string[] = [];
  if (v.isClassic) parts.push('Clásica');
  if (v.gender) parts.push(v.gender === 'female' ? 'Femenina' : v.gender === 'male' ? 'Masculina' : v.gender);
  if (v.style) parts.push(v.style);
  if (v.languageCode) parts.push(v.languageCode);
  if (v.accent) parts.push(v.accent);
  return parts.join(' · ');
}

/**
 * Controlador de la vista de Configuraciones del TUI (Modelo de Gemini y Voz).
 * Gestiona navegación, búsqueda/filtrado, carga del catálogo extendido y guardado en .env.
 */
export class SettingsController {
  private activeTab: SettingsTab = 'model';
  private selectedIndex = 0;
  private searchMode = false;
  private searchQuery = '';
  private voices: VoiceCatalogEntry[] = [...CLASSIC_VOICES];
  private catalogLoading = false;
  private catalogLoaded = false;
  private catalogError?: string;
  private statusMessage?: string;
  private statusIsError = false;
  private applying = false;

  constructor(private readonly callbacks: SettingsControllerCallbacks) {}

  public open(): void {
    this.searchMode = false;
    this.searchQuery = '';
    this.statusMessage = undefined;
    this.statusIsError = false;
    this.syncSelectionToActive();
    this.emitState();
  }

  public refresh(): void {
    this.emitState();
  }

  public getState(): SettingsUIState {
    const items = this.buildFilteredItems();
    if (items.length === 0) {
      this.selectedIndex = 0;
    } else if (this.selectedIndex >= items.length) {
      this.selectedIndex = items.length - 1;
    } else if (this.selectedIndex < 0) {
      this.selectedIndex = 0;
    }

    return {
      activeTab: this.activeTab,
      selectedIndex: this.selectedIndex,
      searchMode: this.searchMode,
      searchQuery: this.searchQuery,
      catalogLoading: this.catalogLoading,
      catalogLoaded: this.catalogLoaded,
      catalogCount: this.voices.length,
      catalogError: this.catalogError,
      statusMessage: this.statusMessage,
      statusIsError: this.statusIsError,
      items,
    };
  }

  public handleKey(str: string, key: Key): void {
    if (this.searchMode) {
      this.handleSearchKey(str, key);
      return;
    }

    if (key.name === 'escape' || key.name === 'a') {
      this.callbacks.onClose();
      return;
    }

    if (key.name === 'r') {
      this.callbacks.onRestart();
      return;
    }

    if (key.name === 'tab' || key.name === 'left' || key.name === 'right') {
      this.switchTab(this.activeTab === 'model' ? 'voice' : 'model');
      return;
    }

    if (str === '1') {
      this.switchTab('model');
      return;
    }
    if (str === '2') {
      this.switchTab('voice');
      return;
    }

    if (key.name === 'up' || key.name === 'k') {
      this.moveSelection(-1);
      return;
    }
    if (key.name === 'down' || key.name === 'j') {
      this.moveSelection(1);
      return;
    }
    if (key.name === 'pageup') {
      this.moveSelection(-10);
      return;
    }
    if (key.name === 'pagedown') {
      this.moveSelection(10);
      return;
    }

    if (str === '/') {
      this.searchMode = true;
      this.emitState();
      return;
    }

    if (key.name === 'f' && this.activeTab === 'voice') {
      void this.fetchExtendedVoices();
      return;
    }

    if (key.name === 'return' || key.name === 'enter' || key.name === 'space') {
      void this.applySelected();
    }
  }

  private handleSearchKey(str: string, key: Key): void {
    if (key.name === 'escape') {
      this.searchQuery = '';
      this.searchMode = false;
      this.selectedIndex = 0;
      this.emitState();
      return;
    }

    if (key.name === 'tab') {
      this.searchMode = false;
      this.searchQuery = '';
      this.switchTab(this.activeTab === 'model' ? 'voice' : 'model');
      return;
    }

    if (key.name === 'up') {
      this.moveSelection(-1);
      return;
    }
    if (key.name === 'down') {
      this.moveSelection(1);
      return;
    }

    if (key.name === 'return' || key.name === 'enter') {
      this.searchMode = false;
      void this.applySelected();
      return;
    }

    if (key.name === 'backspace') {
      if (this.searchQuery.length > 0) {
        this.searchQuery = this.searchQuery.slice(0, -1);
        this.selectedIndex = 0;
      } else {
        this.searchMode = false;
      }
      this.emitState();
      return;
    }

    if (str && !key.ctrl && !key.meta && str.length === 1 && str >= ' ') {
      this.searchQuery += str;
      this.selectedIndex = 0;
      this.emitState();
    }
  }

  private switchTab(tab: SettingsTab): void {
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    this.searchQuery = '';
    this.searchMode = false;
    this.syncSelectionToActive();
    this.emitState();
  }

  private moveSelection(delta: number): void {
    const items = this.buildFilteredItems();
    if (items.length === 0) return;
    this.selectedIndex = Math.max(0, Math.min(items.length - 1, this.selectedIndex + delta));
    this.emitState();
  }

  private syncSelectionToActive(): void {
    const active = this.callbacks.getActiveValues();
    const targetId = this.activeTab === 'model' ? active.model : active.voice;
    const items = this.buildFilteredItems();
    const idx = items.findIndex((item) => item.id.toLowerCase() === targetId.toLowerCase());
    this.selectedIndex = idx >= 0 ? idx : 0;
  }

  private buildFilteredItems(): SettingsListItem[] {
    const active = this.callbacks.getActiveValues();
    const env = this.callbacks.getEnvValues();
    const q = this.searchQuery.trim().toLowerCase();

    if (this.activeTab === 'model') {
      const baseIds = [...SUPPORTED_LIVE_MODELS];
      for (const extra of [active.model, env.model]) {
        if (extra && !baseIds.some((m) => m.toLowerCase() === extra.toLowerCase())) {
          baseIds.unshift(extra);
        }
      }

      const items: SettingsListItem[] = baseIds
        .map((id) => {
          const profile = resolveLiveModelProfile(id);
          return {
            id,
            title: profile.displayName,
            subtitle: `${id} · ${summarizeModelCapabilities(id)}`,
            isActive: id.toLowerCase() === active.model.toLowerCase(),
            isInEnv: id.toLowerCase() === env.model.toLowerCase(),
          };
        })
        .filter(
          (item) =>
            !q ||
            item.id.toLowerCase().includes(q) ||
            item.title.toLowerCase().includes(q) ||
            item.subtitle.toLowerCase().includes(q)
        );

      const trimmed = this.searchQuery.trim();
      if (trimmed && !items.some((i) => i.id.toLowerCase() === trimmed.toLowerCase())) {
        const normalized = normalizeLiveModelId(trimmed);
        items.push({
          id: normalized,
          title: `Usar modelo personalizado: ${normalized}`,
          subtitle: 'ID manual para CRISTI_MODEL',
          isActive: normalized.toLowerCase() === active.model.toLowerCase(),
          isInEnv: normalized.toLowerCase() === env.model.toLowerCase(),
          isCustom: true,
        });
      }

      return items;
    }

    // Pestaña de voces
    const knownVoices = [...this.voices];
    for (const extra of [active.voice, env.voice]) {
      if (extra && !knownVoices.some((v) => v.id.toLowerCase() === extra.toLowerCase())) {
        knownVoices.unshift({
          id: extra,
          displayName: extra,
          style: 'Personalizada',
          isClassic: false,
        });
      }
    }

    const items: SettingsListItem[] = knownVoices
      .filter((v) => {
        if (!q) return true;
        const searchable = [v.id, v.displayName, v.style, v.gender, v.languageCode, v.accent, v.persona]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return searchable.includes(q);
      })
      .map((v) => ({
        id: v.id,
        title: v.displayName && v.displayName !== v.id ? `${v.displayName} (${v.id})` : v.id,
        subtitle: formatVoiceSubtitle(v),
        isActive: v.id.toLowerCase() === active.voice.toLowerCase(),
        isInEnv: v.id.toLowerCase() === env.voice.toLowerCase(),
      }));

    const trimmed = this.searchQuery.trim();
    if (trimmed && !items.some((i) => i.id.toLowerCase() === trimmed.toLowerCase())) {
      items.push({
        id: trimmed,
        title: `Usar voz personalizada: ${trimmed}`,
        subtitle: 'ID manual para CRISTI_VOICE',
        isActive: trimmed.toLowerCase() === active.voice.toLowerCase(),
        isInEnv: trimmed.toLowerCase() === env.voice.toLowerCase(),
        isCustom: true,
      });
    }

    return items;
  }

  private async fetchExtendedVoices(): Promise<void> {
    if (this.catalogLoading) return;
    this.catalogLoading = true;
    this.catalogError = undefined;
    this.statusMessage = 'Cargando catálogo extendido de voces desde Gemini API...';
    this.statusIsError = false;
    this.emitState();

    try {
      const apiVoices = await this.callbacks.onFetchVoices();
      this.voices = mergeVoiceCatalog(apiVoices);
      this.catalogLoaded = true;
      this.catalogLoading = false;
      this.statusMessage = `Catálogo cargado: ${this.voices.length} voces disponibles. Usa [/] para filtrar.`;
      this.statusIsError = false;
      this.emitState();
    } catch (err) {
      this.catalogLoading = false;
      this.catalogError = err instanceof Error ? err.message : String(err);
      this.statusMessage = `No se pudo cargar el catálogo de voces: ${this.catalogError}`;
      this.statusIsError = true;
      this.emitState();
    }
  }

  private async applySelected(): Promise<void> {
    if (this.applying) return;
    const items = this.buildFilteredItems();
    const selected = items[this.selectedIndex];
    if (!selected) return;

    this.applying = true;
    this.statusMessage = `Guardando ${this.activeTab === 'model' ? 'CRISTI_MODEL' : 'CRISTI_VOICE'}=${selected.id} en .env...`;
    this.statusIsError = false;
    this.emitState();

    try {
      const res = await this.callbacks.onApply(this.activeTab, selected.id);
      this.statusMessage = res.message;
      this.statusIsError = !res.ok;
    } catch (err) {
      this.statusMessage = `Error aplicando cambio: ${err instanceof Error ? err.message : String(err)}`;
      this.statusIsError = true;
    } finally {
      this.applying = false;
      this.emitState();
    }
  }

  private emitState(): void {
    this.callbacks.onStateChange(this.getState());
  }
}
