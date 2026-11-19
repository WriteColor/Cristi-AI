import type { IToolHandler, ToolExecutionContext, GeminiFunctionDeclaration } from '../IToolHandler';
import { getElectronBridge } from '../../../services/desktop/ElectronBridge';
import { windowsMediaService } from '../../media/WindowsMediaService';
import { spotifyEmotionBridge } from '../../media/SpotifyEmotionBridge';

export const spotifyControlDeclaration: GeminiFunctionDeclaration = {
  name: 'spotify_control',
  description: 'Controla la reproducción de música en Spotify nativamente: reproducir canciones/artistas/playlists ("play"), pausar ("pause"), reanudar ("resume"), siguiente pista ("next"), pista anterior ("previous"), ajustar volumen ("set_volume"), consultar qué está sonando ("get_status") o listar playlists del usuario ("get_playlists").',
  behavior: 'NON_BLOCKING',
  parameters: {
    type: 'OBJECT',
    properties: {
      action: {
        type: 'STRING',
        enum: ['play', 'pause', 'resume', 'next', 'previous', 'set_volume', 'get_status', 'get_playlists'],
        description: 'Acción de control musical a ejecutar en Spotify.'
      },
      query: {
        type: 'STRING',
        description: 'Búsqueda de canción, artista, álbum o playlist para "play".'
      },
      volume: {
        type: 'INTEGER',
        description: 'Nivel de volumen entre 0 y 100 para "set_volume".'
      }
    },
    required: ['action']
  }
};

export const spotifyControlHandler: IToolHandler = {
  name: 'spotify_control',
  declaration: spotifyControlDeclaration,
  async execute(
    args: {
      action?: 'play' | 'pause' | 'resume' | 'next' | 'previous' | 'set_volume' | 'get_status' | 'get_playlists';
      query?: string;
      volume?: number;
    },
    context?: ToolExecutionContext
  ) {
    if (context?.signal?.aborted) {
      return { status: 'cancelled', message: 'Control de Spotify cancelado por señal de aborto.', cancelled: true };
    }

    const { action } = args || {};
    const bridge = await getElectronBridge();

    switch (action) {
      case 'play': {
        const query = typeof args?.query === 'string' ? args.query.trim() : '';
        try {
          const res = (await bridge.spotifyWebApi('play', { query })) as any;
          if (query) {
            spotifyEmotionBridge.processTrack(query);
          }
          return {
            status: 'success',
            action: 'play',
            query,
            data: res,
            message: query ? `Reproduciendo "${query}" en Spotify.` : 'Reproducción reanudada en Spotify.'
          };
        } catch {
          // Fallback a URI nativa de Windows Spotify
          if (query) {
            const fallbackRes = await windowsMediaService.launchSpotify(query);
            spotifyEmotionBridge.processTrack(query);
            return {
              status: fallbackRes.status === 'success' ? 'success' : 'error',
              action: 'play',
              query,
              fallback: 'windows_native_uri',
              message: `Búsqueda "${query}" enviada al cliente de Spotify en Windows.`
            };
          }
          const toggleRes = await windowsMediaService.control('play_pause');
          return {
            status: toggleRes.status,
            action: 'play',
            fallback: 'windows_media_control',
            message: 'Comando de reproducción enviado a Spotify.'
          };
        }
      }

      case 'pause': {
        try {
          const res = await bridge.spotifyWebApi('pause');
          return {
            status: 'success',
            action: 'pause',
            data: res,
            message: 'Música pausada en Spotify.'
          };
        } catch {
          const fallbackRes = await windowsMediaService.control('play_pause');
          return {
            status: fallbackRes.status,
            action: 'pause',
            fallback: 'windows_media_control',
            message: 'Pausa solicitada a Spotify.'
          };
        }
      }

      case 'resume': {
        try {
          const res = await bridge.spotifyWebApi('resume');
          return {
            status: 'success',
            action: 'resume',
            data: res,
            message: 'Música reanudada en Spotify.'
          };
        } catch {
          const fallbackRes = await windowsMediaService.control('play_pause');
          return {
            status: fallbackRes.status,
            action: 'resume',
            fallback: 'windows_media_control',
            message: 'Reanudación enviada a Spotify.'
          };
        }
      }

      case 'next': {
        try {
          const res = await bridge.spotifyWebApi('next');
          return {
            status: 'success',
            action: 'next',
            data: res,
            message: 'Pista siguiente en Spotify.'
          };
        } catch {
          const fallbackRes = await windowsMediaService.control('next');
          return {
            status: fallbackRes.status,
            action: 'next',
            fallback: 'windows_media_control',
            message: 'Siguiente pista solicitada a Spotify.'
          };
        }
      }

      case 'previous': {
        try {
          const res = await bridge.spotifyWebApi('previous');
          return {
            status: 'success',
            action: 'previous',
            data: res,
            message: 'Pista anterior en Spotify.'
          };
        } catch {
          const fallbackRes = await windowsMediaService.control('previous');
          return {
            status: fallbackRes.status,
            action: 'previous',
            fallback: 'windows_media_control',
            message: 'Pista anterior solicitada a Spotify.'
          };
        }
      }

      case 'set_volume': {
        const vol = typeof args?.volume === 'number' ? Math.max(0, Math.min(100, args.volume)) : 50;
        try {
          const res = await bridge.spotifyWebApi('set_volume', { percent: vol });
          return {
            status: 'success',
            action: 'set_volume',
            volume: vol,
            data: res,
            message: `Volumen de Spotify establecido a ${vol}%.`
          };
        } catch {
          return {
            status: 'error',
            action: 'set_volume',
            volume: vol,
            message: 'No se pudo ajustar el volumen mediante la API de Spotify (requiere sesión activa).'
          };
        }
      }

      case 'get_status': {
        try {
          const res = (await bridge.spotifyWebApi('now_playing')) as any;
          if (res?.item?.name) {
            const title = res.item.name;
            const artist = res.item.artists?.[0]?.name;
            const mood = spotifyEmotionBridge.processTrack(title, artist);
            return {
              status: 'success',
              action: 'get_status',
              isPlaying: res.is_playing ?? true,
              title,
              artist,
              album: res.item.album?.name,
              musicMood: mood,
              message: `Sonando: "${title}" de ${artist || 'artista desconocido'}.`
            };
          }
        } catch {
          // Intentar SMTC status
        }

        const fallback = await windowsMediaService.getStatus();
        const d = (fallback.data as any) || {};
        if (d.isPlaying && d.title) {
          const mood = spotifyEmotionBridge.processTrack(d.title, d.artist);
          return {
            status: 'success',
            action: 'get_status',
            isPlaying: true,
            title: d.title,
            artist: d.artist,
            musicMood: mood,
            message: `Sonando en Windows: "${d.title}" de ${d.artist || 'artista desconocido'}.`
          };
        }

        return {
          status: 'success',
          action: 'get_status',
          isPlaying: false,
          message: 'No hay ninguna pista en reproducción activa actualmente.'
        };
      }

      case 'get_playlists': {
        try {
          const res = (await bridge.spotifyWebApi('get_playlists')) as any;
          const items = Array.isArray(res?.items) ? res.items : [];
          return {
            status: 'success',
            action: 'get_playlists',
            total: res?.total ?? items.length,
            playlists: items.slice(0, 20).map((p: any) => ({
              id: p.id,
              name: p.name,
              tracks_total: p.tracks?.total,
              uri: p.uri
            })),
            message: `Se encontraron ${items.length} playlists del usuario.`
          };
        } catch (err: any) {
          return {
            status: 'error',
            action: 'get_playlists',
            message: err?.message || 'No se pudieron consultar las playlists (requiere sesión autorizada de Spotify).'
          };
        }
      }

      default:
        return {
          status: 'error',
          action,
          message: `Acción de spotify_control "${action}" no reconocida. Acciones válidas: play, pause, resume, next, previous, set_volume, get_status, get_playlists.`
        };
    }
  }
};

export const spotifyTools: IToolHandler[] = [spotifyControlHandler];
