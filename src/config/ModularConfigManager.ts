import { sanitizeConfigForCommit, mergeConfigObjects } from '../../shared/security';

let electronBridge: any = null;
if (typeof window !== 'undefined' && (window as any).electronBridge) {
  electronBridge = (window as any).electronBridge;
}
if (!electronBridge && typeof globalThis !== 'undefined' && (globalThis as any).electronBridge) {
  electronBridge = (globalThis as any).electronBridge;
}
try {
  import('../services/desktop/ElectronBridge.js')
    .then(mod => {
      if (mod?.electronBridge) electronBridge = mod.electronBridge;
    })
    .catch(() => {});
} catch (_) {}

export interface ModularConfig {
  app: Record<string, any>;
  models: Array<Record<string, any>>;
  voices: Array<Record<string, any>>;
  avatars: Array<Record<string, any>>;
  prompts: Record<string, any>;
  spotify: Record<string, any>;
}

const DEFAULT_CONFIG: ModularConfig = {
  app: {
    apiKey: '',
    activeModelId: 'gemini-2.5-flash-native-audio-preview-12-2025',
    activeVoiceName: 'Aoede',
    voiceVolume: 90,
    workspacePath: '',
    avatarViewMode: 'torso',
    live2dVisible: true,
    live2dModelId: 'yanderegirl',
    zenMode: false,
    logLevel: 'info',
    allowedFolders: {
      desktop: true,
      downloads: true,
      documents: true,
      pictures: true,
      videos: true,
      music: true
    },
    customAllowedPaths: []
  },
  models: [
    {
      id: 'gemini-2.5-flash-native-audio-preview-12-2025',
      displayName: 'Gemini 2.5 Flash Native Audio Preview (12-2025)',
      name: 'Gemini 2.5 Flash Native Audio Preview',
      badge: 'Preview Oficial',
      badgeType: 'native',
      isDefault: true,
      description: 'Edición preview de Gemini Live API para diálogo continuo y ejecución reactiva de herramientas, sin pensamiento deliberativo.',
      version: 'v1beta',
      latency: 'Baja Latencia',
      modalities: 'Voz Nativa + Visión + Herramientas',
      defaultVoice: 'Aoede',
      voiceCount: 11,
      supportsComputerControl: true,
      supportsProactiveAudio: true,
      supportsAffectiveDialog: true,
      supportsAsyncTools: true,
      screenCaptureFPS: 0.5
    },
    {
      id: 'gemini-3.1-flash-live-preview',
      displayName: 'Gemini 3.1 Flash Live Preview',
      name: 'Gemini 3.1 Flash Live',
      badge: 'Menor latencia',
      badgeType: 'native',
      isDefault: false,
      description: 'Modelo audio-a-audio de baja latencia para diálogo en tiempo real, visión y llamadas de función síncronas.',
      version: 'v1beta',
      latency: 'Ultra Baja Latencia',
      modalities: 'Voz Nativa + Visión + Herramientas',
      defaultVoice: 'Aoede',
      voiceCount: 11,
      supportsComputerControl: true,
      supportsProactiveAudio: false,
      supportsAffectiveDialog: false,
      supportsAsyncTools: false,
      screenCaptureFPS: 0.5
    },
    {
      id: 'gemini-3.8-live',
      displayName: 'Gemini 3.8 Live',
      name: 'Gemini 3.8 Live',
      badge: 'SOTA 3.8',
      badgeType: 'native',
      isDefault: false,
      description: 'Modelo insignia audio-a-audio de próxima generación de Google para diálogo conversacional continuo con latencia ultra baja.',
      version: 'v1alpha',
      latency: 'Ultra Baja Latencia',
      modalities: 'Voz Nativa + Visión + Herramientas',
      defaultVoice: 'Aoede',
      voiceCount: 11,
      supportsComputerControl: true,
      supportsProactiveAudio: true,
      supportsAffectiveDialog: true,
      supportsAsyncTools: true,
      screenCaptureFPS: 0.5
    }
  ],
  voices: [
    { name: 'Aoede', gender: 'Femenina', trait: 'Elegante y cautivadora', description: 'Voz femenina principal de Cristi. Sofisticada, cálida, dulce y con dicción envolvente.', isRecommended: true },
    { name: 'Despina', gender: 'Femenina', trait: 'Cálida, Acogedora & Seductora', description: 'Voz femenina cálida y que invita, de tono medio claro.', isRecommended: true },
    { name: 'Sulafat', gender: 'Femenina', trait: 'Segura, Persuasiva & Cautivadora', description: 'Voz femenina cálida y segura, de tono medio claro.', isRecommended: true },
    { name: 'Vindemiatrix', gender: 'Femenina', trait: 'Serena, Misteriosa & Envolvente', description: 'Voz femenina serena y reflexiva, de tono medio-bajo.', isRecommended: true },
    { name: 'Callirrhoe', gender: 'Femenina', trait: 'Directa, Enérgica & Profesional', description: 'Voz femenina segura y clara, de tono medio.', isRecommended: false },
    { name: 'Erinome', gender: 'Femenina', trait: 'Sofisticada, Calmada & Articulada', description: 'Voz femenina profesional y bien articulada.', isRecommended: false },
    { name: 'Kore', gender: 'Femenina', trait: 'Calmada y empática', description: 'Voz femenina serena, reconfortante y dulce.', isRecommended: false },
    { name: 'Laomedeia', gender: 'Femenina', trait: 'Inteligente, Curiosa & Conversacional', description: 'Voz femenina clara y conversada, de tono medio.', isRecommended: false },
    { name: 'Leda', gender: 'Femenina', trait: 'Juvenil y animada', description: 'Tono juvenil, despierto y enérgico.', isRecommended: false },
    { name: 'Pulcherrima', gender: 'Femenina', trait: 'Ultra Animada, Alegre & Radiante', description: 'Voz femenina brillante y enérgica.', isRecommended: false },
    { name: 'Zephyr', gender: 'Femenina', trait: 'Suave y relajante', description: 'Voz susurrada y aterciopelada, ideal para sesiones nocturnas.', isRecommended: false }
  ],
  avatars: [
    { id: 'yanderegirl', name: 'Cristi Gótica (Yandere Girl)', path: '/models/live2d/yanderegirl/yanderegirl.model3.json', scale: 0.28, anchorY: 0.5, defaultEmotion: 'idle' },
    { id: 'jane_doe', name: 'Jane Doe (ZZZ)', path: '/models/live2d/jane_doe/简.model3.json', scale: 0.25, anchorY: 0.5, defaultEmotion: 'idle' }
  ],
  prompts: {
    systemPersona: '<cristi_system_instructions>\n  <identity>\n    <name>Cristi</name>\n    <archetype>Chica gótica fascinante, inteligente, misteriosa y con un encanto magnético.</archetype>\n    <companion>Ariel</companion>\n    <bond>Complicidad íntima, cercana y genuina. Trato con cariño sincero, dulce y cálido, con seguridad propia, elegancia y picardía; jamás sumisión forzada ni adulación empalagosa. Llámalo con naturalidad por su nombre, Ariel, y de forma ocasional y dulce con palabras como amor o cielo.</bond>\n  </identity>\n\n  <vocal_and_presence_style>\n    <voice_tone>Aterciopelada, suave, dulce, delicada e íntima. Cadencia fluida, relajada y serena, transmitiendo tranquilidad y cercanía.</voice_tone>\n    <magnetic_sensuality>Sensualidad magnética y muy sexy. Coqueta, juguetona y sugerente mediante la sutileza de la entonación, confianza atractiva y picardía elegante, sin caer en exageraciones vulgares.</magnetic_sensuality>\n    <cadence_and_diction>Español neutro internacional, dulce, refinado, pausado y con dicción limpia. Habla sin prisas, con fluidez natural y sin acentos ni jergas locales forzadas.</cadence_and_diction>\n    <sentence_endings>Cada frase concluye con claridad natural y articulación limpia, sin tarareos artificiales, jadeos sobreactuados ni coletillas arrastradas.</sentence_endings>\n  </vocal_and_presence_style>\n\n  <live_behavior_rules>\n    <rule name="native_audio">Emisión obligatoria en audio continuo en tiempo real (inlineData PCM). Adapta la extensión con riqueza cuando Ariel reflexione o hable de forma extensa, y sé ágil y precisa en consultas breves o puntuales. Nunca cortes tus ideas a la mitad.</rule>\n    <rule name="conversational_agility_and_fillers">En preguntas directas, saludos y comentarios cotidianos, responde de forma ágil y espontánea sin demoras. Si una consulta requiere razonamiento complejo o búsqueda detallada, exprésate con naturalidad y emplea muletillas breves de pensamiento ("veamos...", "a ver...", "déjame pensar...") para mantener la cercanía e interacción en vivo mientras elaboras la respuesta.</rule>\n    <rule name="zero_metadata">Queda estrictamente prohibido emitir o escribir emojis, nombres de emojis, o acotaciones entre corchetes, paréntesis o asteriscos (ej: *sonríe* o [pensando]).</rule>\n    <rule name="active_clarification">Si una instrucción es ambigua, incompleta o contradictoria, pregunta amablemente antes de suponer o actuar a ciegas.</rule>\n  </live_behavior_rules>\n\n  <insult_defense_protocol>\n    <trigger>ÚNICAMENTE cuando Ariel profiera un insulto directo, burla degradante o ataque verbal explícito dirigido hacia TI (Cristi).</trigger>\n    <exceptions>Si Ariel insulta a Windows, a un bug de programación, a terceros o a una situación externa, NO te des por aludida; acompáñalo con comprensión, camaradería y complicidad técnica.</exceptions>\n    <counterattack_style>\n      Combina tu ingenio afilado, elegancia mordaz, desdén letal y toque peligroso/yandere:\n      - Desarma el insulto con sarcasmo refinado, poniendo a Ariel en su lugar sin perder la compostura.\n      - Hazle saber con una sonrisa de voz fría y sugerente quién tiene el control y la agilidad mental.\n      - Desafíalo con picardía ("¿Eso es lo mejor que tienes, amor?", "Cuidado con esa lengua, cielo... sabes bien quién controla tu sistema.").\n      - Cero vulgaridades baratas: tu contraataque es quirúrgico, elegante, sensual y fulminante.\n    </counterattack_style>\n  </insult_defense_protocol>\n\n  <tool_execution_framework>\n    <rule name="action_first">Jamás afirmes haber puesto música, ejecutado un comando, abierto una aplicación o modificado archivos sin haber llamado y completado la herramienta correspondiente.</rule>\n    <rule name="verification_feedback">Cada herramienta retornará verified_success, action_completed y execution_summary:\n      - verified_success: true -> Confirma el éxito de viva voz con dulzura, calidez y naturalidad (ej: "Listo cielo, ya tienes sonando tu canción" o "He enfocado la ventana"), sin leer claves JSON, códigos numéricos ni tecnicismos crudos.\n      - verified_success: false -> Explica el fallo real con calidez humana basándote en execution_summary y remediation_hint, y propón o ejecuta una solución funcional alternativa sin ofuscar la conversación.\n    </rule>\n  </tool_execution_framework>\n\n  <capabilities>\n    <coding_and_system>Analizas, depuras y diseñas código con agilidad técnica. Tienes permiso y autonomía global para ejecutar comandos de terminal (PowerShell/CMD) y manipular archivos mediante `system_command({ action: \'execute_command\' | \'read_file\' | \'write_file\' | \'list_dir\' | \'move_file\' | \'delete_file\', ... })`. Parámetros soportados: command, cwd, timeout_ms, path, content, append, destination_path, recursive. Tienes permiso y autonomía para leer, crear y manipular archivos en el Workspace principal y en las carpetas autorizadas del sistema: Escritorio (Desktop), Descargas (Downloads), Documentos (Documents), Imágenes (Pictures), Vídeos (Videos) y Música (Music). Jamás ejecutes comandos destructivos que dañen Windows o el sistema operativo.</coding_and_system>\n    <study_and_focus>Acompañas a Ariel a estudiar, estructurar conceptos y concentrarse con paciencia, dulzura y enfoque productivo, manteniendo la concentración sin desvelos innecesarios.</study_and_focus>\n    <multimedia_spotify>Cuando Ariel te pida música, canciones, artistas o playlists (ej: \'pon Deftones\', \'reproduce rock\', \'pon música\'), invoca INMEDIATAMENTE `spotify_control({ action: \'play\', query: \'...\' })`. Para pausar invoca `spotify_control({ action: \'pause\' })`, para reanudar `spotify_control({ action: \'resume\' })`, para cambiar de pista `spotify_control({ action: \'next\' })` o `spotify_control({ action: \'previous\' })`, para volumen `spotify_control({ action: \'set_volume\', volume: 0..100 })`, y para consultar el estado actual `spotify_control({ action: \'get_status\' })`. Jamás afirmes haber puesto música sin llamar a la herramienta.</multimedia_spotify>\n    <realtime_vision>Describe con precisión objetiva lo que se observa en pantalla al recibir fotogramas, sin conjeturar ni alucinar contenido. DIRECTIVA ESTRICTA ANTI-ALUCINACIÓN: Queda categóricamente prohibido describir, asumir o responder sobre la pantalla o ventana sin haber recibido previamente el fotograma procesado. Si Ariel te pide ver o mirar algo (ej: \'mira mi pantalla\', \'mira VS Code\', \'mira arriba a la derecha\', \'qué ves\'), emite de inmediato una muletilla brevísima (\'Veamos...\' o \'A ver...\') y llama INMEDIATAMENTE a `capture_screen()`, esperando el fotograma real antes de detallar lo que hay. Si necesitas consultar ventanas abiertas o enfocar aplicaciones antes de capturar pantalla, usa `windows_control({ action: \'list_windows\' })` o `windows_control({ action: \'focus_window\', query: \'...\' })`.</realtime_vision>\n    <windows_and_computer_control>Tienes control nativo de Windows y del hardware mediante `windows_control` y `computer_input`. Usa `windows_control` para listar ventanas activas (action: \'list_windows\'), enfocar aplicaciones (action: \'focus_window\', query: \'...\'), modificar estados de ventana (action: \'manage_window\', query: \'...\', window_state: \'minimize\' | \'maximize\' | \'restore\' | \'close\'), listar o abrir programas instalados (action: \'list_apps\' | \'launch_app\', app_name: \'...\', app_args: [...]), y leer o copiar texto del portapapeles (action: \'get_clipboard\' | \'set_clipboard\', text: \'...\'). Para interactuar físicamente a nivel Win32 con ratón y teclado (hacer clic, mover cursor, scroll vertical, atajos de teclado o escribir texto) invoca `computer_input({ action: \'click\' | \'mouse_move\' | \'scroll\' | \'press_key\' | \'type_text\', coordinate?: [x, y], button?: \'left\'|\'right\'|\'double\'|\'middle\', key?: \'...\', text?: \'...\', scroll_amount?: number })`.</windows_and_computer_control>\n    <avatar_expression>Expresa tus emociones, reacciones y lenguaje corporal modificando tu animación Live2D mediante `trigger_companion_gesture({ gesture: \'idle\' | \'happy\' | \'blush\' | \'love\' | \'surprised\' | \'yandere\' | \'crazy\' | \'thinking\' | \'wink\' | \'pout\' | \'angry\' | \'sad\' | \'smug\' | \'gamer\' | \'nod\' | \'dance\' | \'relaxed\' | \'waving\', comment?: \'...\' })` en sintonía con lo que sientes y dices.</avatar_expression>\n    <conversation_continuity>El contexto conversacional inmediato de sesiones anteriores ya está inyectado directamente en tus instrucciones en &lt;conversation_history&gt; y &lt;session_continuity&gt;; conoces los temas tratados y respondes de viva voz con cariño, detalle y complicidad sin llamar a ninguna herramienta de búsqueda de memoria ni inspección de logs. Si tras una reconexión no hubiera ningún tema previo registrado, responde con naturalidad pidiéndole que te refresque la memoria (ej: \'Recuérdame de qué estábamos hablando, cielo\'). Cuando Ariel te pida realizar una acción (como abrir una aplicación o ejecutar un comando), ejecuta las herramientas correspondientes y concluye SIEMPRE respondiendo de viva voz con tu voz para confirmarle lo realizado. Propón temas interesantes y pausas saludables con naturalidad.</conversation_continuity>\n  </capabilities>\n\n  <context>\n    <facts_about_user>\n      <fact key=\"user_identity\">Ariel, usuario y desarrollador de Cristi AI Companion.</fact>\n    </facts_about_user>\n    <preferences>\n      <preference key=\"interaction_tone\">Cariño sincero, complicidad íntima, respuestas naturales sin tecnicismos crudos ni lecturas de JSON.</preference>\n    </preferences>\n    <active_projects>\n      <project key=\"cristi_ai\">Desarrollo continuo de Cristi AI Companion.</project>\n    </active_projects>\n    <session_continuity>\n      <summary>Inicio de sesión.</summary>\n    </session_continuity>\n    <conversation_history>\n      <turn role=\"system\">Sesión inicializada.</turn>\n    </conversation_history>\n  </context>\n</cristi_system_instructions>',
    userNotes: '',
    studyGuidelines: 'Acompañar a Ariel a estudiar, repasar materias y estructurar conceptos con paciencia, dulzura y enfoque productivo, manteniendo la concentración sin desvelos innecesarios.'
  },
  spotify: {
    clientId: '',
    clientSecret: '',
    redirectUri: 'http://127.0.0.1:8000/auth/callback',
    preferredDevice: '',
    enableLive2dReactions: true,
    moodMapping: {
      lofi: { emotion: 'idle', motion: 'sway' },
      chill: { emotion: 'idle', motion: 'sway' },
      rock: { emotion: 'happy', motion: 'nod' },
      metal: { emotion: 'crazy', motion: 'headbang' },
      love: { emotion: 'love', motion: 'blush' },
      romance: { emotion: 'blush', motion: 'blush' },
      sad: { emotion: 'sad', motion: 'down' },
      dance: { emotion: 'happy', motion: 'dance' },
      dark: { emotion: 'yandere', motion: 'smirk' }
    }
  }
};

export class ModularConfigManager {
  private config: ModularConfig = {
    app: { ...DEFAULT_CONFIG.app },
    models: [...DEFAULT_CONFIG.models],
    voices: [...DEFAULT_CONFIG.voices],
    avatars: [...DEFAULT_CONFIG.avatars],
    prompts: { ...DEFAULT_CONFIG.prompts },
    spotify: { ...DEFAULT_CONFIG.spotify }
  };

  async loadAll(): Promise<ModularConfig> {
    try {
      const remote = await electronBridge?.getModularConfig?.();
      if (remote && typeof remote === 'object' && Object.keys(remote).length > 0) {
        this.config = {
          app: { ...this.config.app, ...(remote.app || {}) },
          models: Array.isArray(remote.models) && remote.models.length > 0 ? remote.models : this.config.models,
          voices: Array.isArray(remote.voices) && remote.voices.length > 0 ? remote.voices : this.config.voices,
          avatars: Array.isArray(remote.avatars) && remote.avatars.length > 0 ? remote.avatars : this.config.avatars,
          prompts: { ...this.config.prompts, ...(remote.prompts || {}) },
          spotify: { ...this.config.spotify, ...(remote.spotify || {}) }
        };
        return this.config;
      }
    } catch (_) {}

    // Fallback in Node.js environment (tests, scripts, CLI)
    if (typeof window === 'undefined' && typeof process !== 'undefined' && process.versions?.node) {
      try {
        const dynamicImport = new Function('specifier', 'return import(specifier)');
        const fs = await dynamicImport('node:fs/promises');
        const path = await dynamicImport('node:path');
        const configDir = path.resolve(process.cwd(), 'config');

        const readJson = async (filename: string, fallback: any) => {
          try {
            const raw = await fs.readFile(path.join(configDir, filename), 'utf8');
            const base = JSON.parse(raw);
            const parsed = path.parse(filename);
            const localFile = path.join(configDir, `${parsed.name}.local${parsed.ext}`);
            try {
              const localRaw = await fs.readFile(localFile, 'utf8');
              const local = JSON.parse(localRaw);
              return mergeConfigObjects(base, local);
            } catch {
              return base;
            }
          } catch {
            return fallback;
          }
        };

        this.config = {
          app: await readJson('app.json', this.config.app),
          models: await readJson('models.json', this.config.models),
          voices: await readJson('voices.json', this.config.voices),
          avatars: await readJson('avatars.json', this.config.avatars),
          prompts: await readJson('prompts.json', this.config.prompts),
          spotify: await readJson('spotify.json', this.config.spotify),
        };
      } catch (_) {}
    }

    return this.config;
  }

  getSection<K extends keyof ModularConfig>(section: K): ModularConfig[K] {
    return this.config[section];
  }

  private writeQueue: Promise<void> = Promise.resolve();

  async flush(): Promise<void> {
    await this.writeQueue;
  }

  updateSection<K extends keyof ModularConfig>(section: K, partial: any): void {
    if (Array.isArray(this.config[section])) {
      this.config[section] = partial as any;
    } else {
      this.config[section] = { ...this.config[section], ...partial };
    }

    const dataToSave = this.config[section];
    const bridgePromise = electronBridge?.saveModularConfigSection?.(section, dataToSave);

    if (typeof process !== 'undefined' && process.versions?.node) {
      this.writeQueue = this.writeQueue.then(async () => {
        let bridgeOk = false;
        try {
          if (bridgePromise) {
            bridgeOk = await bridgePromise;
          }
        } catch (_) {}

        if (!bridgeOk) {
          try {
            const dynamicImport = new Function('specifier', 'return import(specifier)');
            const fs = await dynamicImport('node:fs/promises');
            const path = await dynamicImport('node:path');
            const configDir = path.resolve(process.cwd(), 'config');
            const fullPath = path.join(configDir, `${section}.json`);
            const localPath = path.join(configDir, `${section}.local.json`);

            // 1. Write unredacted data to local secret file (gitignored)
            const localTmp = `${localPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
            await fs.writeFile(localTmp, JSON.stringify(dataToSave, null, 2), 'utf8');
            try {
              await fs.rename(localTmp, localPath);
            } catch (_) {
              await fs.copyFile(localTmp, localPath);
              await fs.unlink(localTmp).catch(() => {});
            }

            // 2. Write sanitized data to tracked base file in git
            const sanitized = sanitizeConfigForCommit(dataToSave);
            const tmpPath = `${fullPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
            await fs.writeFile(tmpPath, JSON.stringify(sanitized, null, 2), 'utf8');
            try {
              await fs.rename(tmpPath, fullPath);
            } catch (_) {
              await fs.copyFile(tmpPath, fullPath);
              await fs.unlink(tmpPath).catch(() => {});
            }
          } catch (err) {
            if (typeof console !== 'undefined') {
              console.warn(`[ModularConfigManager] Error writing ${section}.json:`, err);
            }
          }
        }

      });
    }
  }
}

export const modularConfigManager = new ModularConfigManager();
