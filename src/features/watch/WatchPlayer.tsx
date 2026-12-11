import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronUp,
  ExternalLink,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  Play,
  RefreshCw,
  Tv,
  Volume2,
  VolumeX,
  WifiOff,
  PictureInPicture2,
} from 'lucide-react';
import { openExternal } from '../../lib/bridge';
import { Badge, Button, EmptyState, IconButton } from '../../kit';
import { reportVideoAudible } from '../atmosphere/playbackContext';

import type { BufferPresetId, KinoChannel } from './watchShared';
import {
  BUFFER_PRESETS,
  BUFFER_PRESET_ORDER,
  readBufferPreset,
  readVolume,
  siteUrlForChannel,
  writeBufferPreset,
  writeVolume,
} from './watchShared';
import {
  buildHlsConfig,
  findNextBufferedRangeStart,
  getForwardBufferSeconds,
  getLiveLagSeconds,
  isAuthOrExpiredHttpStatus,
  seekIntoBuffered,
} from './watchHls';

type PlayerStatus = 'idle' | 'loading' | 'ready' | 'error';
type LoadPhase = 'connecting' | 'prebuffering' | 'ready';

const RETRY_BACKOFFS_MS = [900, 1800, 3000, 4500, 6000] as const;
const MAX_FATAL_RETRIES = RETRY_BACKOFFS_MS.length;
const STABLE_PLAYBACK_RESET_MS = 15_000;
const MEDIA_ERROR_ESCALATION_WINDOW_MS = 20_000;
const REBUFFER_DELAY_MS = 400;
const PREBUFFER_POLL_MS = 250;
const TELEMETRY_INTERVAL_MS = 1000;
const WATCHDOG_INTERVAL_MS = 1000;
const WATCHDOG_NUDGE_MS = 5000;
const WATCHDOG_NUDGE_COOLDOWN_MS = 3000;
const WATCHDOG_MEDIA_RECOVERY_MS = 12_000;
const WATCHDOG_RELOAD_MS = 20_000;
const MOUSE_BUMP_THROTTLE_MS = 200;

const BUFFER_SELECT_HINT =
  'Больший запас буфера сглаживает скачки сети за счёт небольшой задержки эфира';

interface PlayerLevel {
  index: number;
  height: number;
  bitrate: number;
}

interface PopoverOption<T extends string | number> {
  value: T;
  label: string;
  shortLabel?: string;
}

function PlayerPillMenu<T extends string | number>({
  ariaLabel,
  prefix,
  title,
  value,
  options,
  onChange,
  onOpenChange,
}: {
  ariaLabel: string;
  prefix: string;
  title?: string;
  value: T;
  options: readonly PopoverOption<T>[];
  onChange: (next: T) => void;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const current = options.find((opt) => opt.value === value) ?? options[0];

  const updateOpen = useCallback(
    (next: boolean) => {
      setOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) updateOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        updateOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, updateOpen]);

  return (
    <div className="watch-pill-menu" ref={rootRef}>
      <button
        type="button"
        className="ui-button ui-button--small watch-pill-menu__trigger"
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={title}
        onClick={() => updateOpen(!open)}
      >
        <span className="watch-pill-menu__prefix">{prefix}</span>
        <span className="watch-pill-menu__value">{current?.shortLabel ?? current?.label}</span>
        <ChevronUp size={13} aria-hidden className={open ? 'is-open' : undefined} />
      </button>
      {open && (
        <div className="watch-pill-menu__popover" id={menuId} role="menu" aria-label={ariaLabel}>
          {options.map((opt) => {
            const selected = opt.value === value;
            return (
              <button
                key={String(opt.value)}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                className="watch-pill-menu__item"
                onClick={() => {
                  updateOpen(false);
                  if (opt.value !== value) onChange(opt.value);
                }}
              >
                <span>{opt.label}</span>
                {selected && <Check size={13} aria-hidden />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface PlayerControlsProps {
  status: PlayerStatus;
  playing: boolean;
  muted: boolean;
  volume: number;
  fullscreen: boolean;
  pipSupported: boolean;
  pipActive: boolean;
  levels: PlayerLevel[];
  currentLevel: number; // -1 = auto
  levelsUseful: boolean;
  usingHlsJs: boolean;
  bufferedSeconds: number;
  behindLive: boolean;
  bufferPreset: BufferPresetId;
  onTogglePlay: () => void;
  onToggleMute: () => void;
  onVolume: (v: number) => void;
  onToggleFullscreen: () => void;
  onTogglePip: () => void;
  onLevel: (index: number) => void;
  onBufferPreset: (preset: BufferPresetId) => void;
  onJumpToLive: () => void;
  onMenuOpenChange?: (open: boolean) => void;
}

const BUFFER_OPTIONS: readonly PopoverOption<BufferPresetId>[] = BUFFER_PRESET_ORDER.map((id) => ({
  value: id,
  label: BUFFER_PRESETS[id].label,
  shortLabel: BUFFER_PRESETS[id].shortLabel,
}));

function PlayerControls({
  status,
  playing,
  muted,
  volume,
  fullscreen,
  pipSupported,
  pipActive,
  levels,
  currentLevel,
  levelsUseful,
  usingHlsJs,
  bufferedSeconds,
  behindLive,
  bufferPreset,
  onTogglePlay,
  onToggleMute,
  onVolume,
  onToggleFullscreen,
  onTogglePip,
  onLevel,
  onBufferPreset,
  onJumpToLive,
  onMenuOpenChange,
}: PlayerControlsProps) {
  const roundedBuffer = Math.round(bufferedSeconds);
  const bufferPillClass =
    roundedBuffer < 4
      ? 'watch-buffer-pill is-low'
      : roundedBuffer >= 6
        ? 'watch-buffer-pill is-healthy'
        : 'watch-buffer-pill';

  const qualityOptions: PopoverOption<number>[] = [
    { value: -1, label: 'Авто', shortLabel: 'Авто' },
    ...levels.map((l) => {
      const label = l.height ? `${l.height}p` : `${Math.round(l.bitrate / 1000)} кбит/с`;
      return { value: l.index, label, shortLabel: label };
    }),
  ];

  return (
    <div className="watch-player-controls" onClick={(e) => e.stopPropagation()}>
      <IconButton
        icon={playing ? <Pause size={18} aria-hidden /> : <Play size={18} aria-hidden />}
        onClick={onTogglePlay}
        aria-label={playing ? 'Пауза (пробел)' : 'Воспроизвести (пробел)'}
        disabled={status !== 'ready'}
      />

      <div className="watch-volume-group">
        <IconButton
          icon={
            muted || volume === 0 ? (
              <VolumeX size={18} aria-hidden />
            ) : (
              <Volume2 size={18} aria-hidden />
            )
          }
          onClick={onToggleMute}
          aria-label={muted ? 'Включить звук (M)' : 'Выключить звук (M)'}
          disabled={status !== 'ready'}
        />
        <input
          className="watch-volume"
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={muted ? 0 : volume}
          onChange={(e) => onVolume(Number(e.target.value))}
          aria-label="Громкость"
          disabled={status !== 'ready'}
        />
      </div>

      {status === 'ready' && (
        <Badge variant="live">
          <span className="watch-dot" /> LIVE
        </Badge>
      )}

      {status === 'ready' && (behindLive || !playing) && (
        <Button small variant="quiet" className="watch-live-jump" onClick={onJumpToLive}>
          К эфиру
        </Button>
      )}

      {status === 'ready' && usingHlsJs && (
        <span className={bufferPillClass} title="Запас видео впереди от текущего момента">
          Буфер {roundedBuffer} с
        </span>
      )}

      <div className="watch-player-spacer" />

      {usingHlsJs && (
        <PlayerPillMenu
          ariaLabel="Режим буфера"
          prefix="Буфер"
          title={BUFFER_SELECT_HINT}
          value={bufferPreset}
          options={BUFFER_OPTIONS}
          onChange={onBufferPreset}
          onOpenChange={onMenuOpenChange}
        />
      )}

      {levelsUseful && levels.length > 0 && (
        <PlayerPillMenu
          ariaLabel="Качество видео"
          prefix="Качество"
          value={currentLevel}
          options={qualityOptions}
          onChange={onLevel}
          onOpenChange={onMenuOpenChange}
        />
      )}

      {pipSupported && (
        <IconButton
          icon={<PictureInPicture2 size={18} aria-hidden />}
          onClick={onTogglePip}
          aria-label={pipActive ? 'Выйти из мини-плеера' : 'Мини-плеер поверх окон (PiP)'}
          disabled={status !== 'ready'}
          title={pipActive ? 'Выйти из мини-плеера' : 'Мини-плеер поверх окон'}
        />
      )}

      <IconButton
        icon={fullscreen ? <Minimize size={18} aria-hidden /> : <Maximize size={18} aria-hidden />}
        onClick={onToggleFullscreen}
        aria-label={fullscreen ? 'Выйти из полноэкранного режима (Esc)' : 'На весь экран'}
      />
    </div>
  );
}

interface PlayerPaneProps {
  channel: KinoChannel;
  onOpenSite: () => void;
  onOpenSitePage: () => void;
  onRefreshStream?: () => Promise<string | null>;
  /** False when WatchView is kept hidden offscreen solely to preserve PiP across routes. */
  active?: boolean;
  /** Optional left/right slots rendered in the YouTube info-panel below the video stage. */
  subbarLeft?: ReactNode;
  subbarActions?: ReactNode;
}

export function PlayerPane({
  channel,
  onOpenSite,
  onOpenSitePage,
  onRefreshStream,
  active = true,
  subbarLeft,
  subbarActions,
}: PlayerPaneProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const hlsRef = useRef<import('hls.js').default | null>(null);
  const retryTimer = useRef<number | null>(null);
  const retryCount = useRef(0);
  const mediaErrorStateRef = useRef({ count: 0, lastAt: 0 });
  const hideTimer = useRef<number | null>(null);
  const lastMouseBumpRef = useRef(0);
  const menuOpenRef = useRef(false);
  const skipPrebufferRef = useRef<(() => void) | null>(null);
  const watchdogRecoverRef = useRef<(() => void) | null>(null);
  const onRefreshStreamRef = useRef(onRefreshStream);
  onRefreshStreamRef.current = onRefreshStream;

  const [status, setStatus] = useState<PlayerStatus>('idle');
  const [loadPhase, setLoadPhase] = useState<LoadPhase>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true); // no autoplay sound
  const [volume, setVolume] = useState(() => readVolume());
  const [bufferPreset, setBufferPreset] = useState<BufferPresetId>(() => readBufferPreset());
  const [usingHlsJs, setUsingHlsJs] = useState(false);
  const [bufferedSeconds, setBufferedSeconds] = useState(0);
  const [rebuffering, setRebuffering] = useState(false);
  const [behindLive, setBehindLive] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [levels, setLevels] = useState<PlayerLevel[]>([]);
  const [currentLevel, setCurrentLevel] = useState(-1);
  const [levelsUseful, setLevelsUseful] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const controlsVisibleRef = useRef(controlsVisible);
  controlsVisibleRef.current = controlsVisible;
  const activeRef = useRef(active);
  activeRef.current = active;
  const statusRef = useRef(status);
  statusRef.current = status;

  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const prevStreamKeyRef = useRef<{ sessionKey: number; reloadNonce: number } | null>(null);
  const refreshingStreamRef = useRef(false);
  const silentRefreshedUrlRef = useRef<string | null>(null);

  const propUrl = channel.url ?? '';
  const channelId = channel.id;
  const latestPropUrlRef = useRef(propUrl);
  latestPropUrlRef.current = propUrl;

  const [streamSession, setStreamSession] = useState(() => ({
    channelId,
    url: propUrl,
    key: 0,
  }));

  if (streamSession.channelId !== channelId || streamSession.url !== propUrl) {
    const isSilentRefresh =
      streamSession.channelId === channelId &&
      Boolean(propUrl) &&
      (refreshingStreamRef.current || silentRefreshedUrlRef.current === propUrl);
    if (isSilentRefresh) {
      setStreamSession((prev) => ({ ...prev, url: propUrl }));
    } else {
      setStreamSession((prev) => ({ channelId, url: propUrl, key: prev.key + 1 }));
    }
  }

  useEffect(() => {
    if (silentRefreshedUrlRef.current === propUrl) {
      silentRefreshedUrlRef.current = null;
    }
  }, [propUrl]);

  const sessionUrlRef = useRef({ key: streamSession.key, url: streamSession.url });
  if (sessionUrlRef.current.key !== streamSession.key) {
    sessionUrlRef.current = { key: streamSession.key, url: streamSession.url };
  }

  const activePreset = BUFFER_PRESETS[bufferPreset];

  const clearRetry = useCallback(() => {
    if (retryTimer.current !== null) {
      window.clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
  }, []);

  const destroyHls = useCallback(() => {
    if (hlsRef.current) {
      try {
        hlsRef.current.destroy();
      } catch {
        // ignore
      }
      hlsRef.current = null;
    }
  }, []);

  // Full teardown whenever stream session, manual retry, or bufferPreset changes, or on unmount.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const sessionUrl = sessionUrlRef.current.url;

    destroyHls();
    clearRetry();
    refreshingStreamRef.current = false;
    silentRefreshedUrlRef.current = null;
    skipPrebufferRef.current = null;
    watchdogRecoverRef.current = null;
    retryCount.current = 0;
    mediaErrorStateRef.current = { count: 0, lastAt: 0 };
    setLevels([]);
    setCurrentLevel(-1);
    setLevelsUseful(false);
    setError(null);
    setPlaying(false);
    setBufferedSeconds(0);
    setRebuffering(false);
    setBehindLive(false);
    setLoadPhase('connecting');

    // Reset element cleanly so old buffers are released.
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch {
      // ignore
    }

    const prevKey = prevStreamKeyRef.current;
    const shouldResetMute =
      prevKey === null ||
      prevKey.sessionKey !== streamSession.key ||
      prevKey.reloadNonce !== reloadNonce;
    prevStreamKeyRef.current = { sessionKey: streamSession.key, reloadNonce };

    if (!sessionUrl) {
      setUsingHlsJs(false);
      setStatus('idle');
      return;
    }

    const preset = BUFFER_PRESETS[bufferPreset];
    const nativeHls = video.canPlayType('application/vnd.apple.mpegurl') !== '';
    setUsingHlsJs(!nativeHls);
    setStatus('loading');
    if (shouldResetMute) {
      video.muted = true;
      setMuted(true);
    } else {
      video.muted = mutedRef.current;
    }
    video.volume = volumeRef.current;

    let disposed = false;
    let failed = false;
    let manifestParsed = false;
    let prebuffering = false;
    let prebufferDone = false;
    let awaitingRecoveryPlay = false;
    let recoveryInFlight = false;
    let activeUrl = sessionUrl;
    let prebufferCheckTimer: number | null = null;
    let prebufferTimeoutTimer: number | null = null;

    const clearPrebufferTimers = () => {
      if (prebufferCheckTimer !== null) {
        window.clearInterval(prebufferCheckTimer);
        prebufferCheckTimer = null;
      }
      if (prebufferTimeoutTimer !== null) {
        window.clearTimeout(prebufferTimeoutTimer);
        prebufferTimeoutTimer = null;
      }
    };

    const startPlayback = () => {
      if (!disposed && !failed) {
        video.play().catch(() => {
          if (!disposed && !failed) setPlaying(false);
        });
      }
    };

    const fail = (message: string) => {
      if (disposed || failed) return;
      failed = true;
      prebuffering = false;
      awaitingRecoveryPlay = false;
      clearPrebufferTimers();
      clearRetry();
      skipPrebufferRef.current = null;
      watchdogRecoverRef.current = null;
      setRebuffering(false);
      setStatus('error');
      setError(message);
      destroyHls();
    };

    const finishPrebuffer = (shouldPlay: boolean) => {
      if (disposed || failed || prebufferDone) return;
      prebuffering = false;
      prebufferDone = true;
      awaitingRecoveryPlay = false;
      clearPrebufferTimers();
      skipPrebufferRef.current = null;
      seekIntoBuffered(video);
      setBufferedSeconds(Math.round(getForwardBufferSeconds(video)));
      setLoadPhase('ready');
      setStatus('ready');
      if (shouldPlay) startPlayback();
    };

    const checkPrebuffer = () => {
      if (disposed || failed || !prebuffering || prebufferDone) return;
      seekIntoBuffered(video);
      const ahead = getForwardBufferSeconds(video);
      const shown = Math.round(ahead);
      setBufferedSeconds((prev) => (prev === shown ? prev : shown));
      if (ahead >= preset.prebufferSeconds) {
        finishPrebuffer(true);
      }
    };

    const beginPrebuffer = () => {
      if (disposed || failed) return;
      clearPrebufferTimers();
      if (preset.prebufferSeconds <= 0) {
        finishPrebuffer(true);
        return;
      }
      prebuffering = true;
      prebufferDone = false;
      skipPrebufferRef.current = () => finishPrebuffer(true);
      setLoadPhase('prebuffering');
      setStatus('loading');
      checkPrebuffer();
      if (prebufferDone || disposed || failed) return;
      prebufferCheckTimer = window.setInterval(checkPrebuffer, PREBUFFER_POLL_MS);
      prebufferTimeoutTimer = window.setTimeout(
        () => finishPrebuffer(true),
        preset.prebufferMaxWaitMs,
      );
    };

    const recover = (operation: () => void | Promise<void>, message: string) => {
      if (disposed || failed || retryTimer.current !== null || recoveryInFlight) return;
      if (retryCount.current >= MAX_FATAL_RETRIES) {
        fail(message);
        return;
      }
      const delay =
        RETRY_BACKOFFS_MS[retryCount.current] ?? RETRY_BACKOFFS_MS[RETRY_BACKOFFS_MS.length - 1]!;
      retryCount.current += 1;
      awaitingRecoveryPlay = prebufferDone;
      prebuffering = false;
      clearPrebufferTimers();
      skipPrebufferRef.current = null;
      setRebuffering(false);
      setLoadPhase('connecting');
      setStatus('loading');
      setError(null);
      retryTimer.current = window.setTimeout(() => {
        retryTimer.current = null;
        if (disposed || failed) return;
        try {
          const result = operation();
          if (result && typeof (result as Promise<void>).then === 'function') {
            recoveryInFlight = true;
            (result as Promise<void>)
              .catch(() => {
                if (!disposed && !failed) fail(message);
              })
              .finally(() => {
                recoveryInFlight = false;
              });
          }
        } catch {
          fail(message);
        }
      }, delay);
    };

    const onNativePlayable = () => {
      if (disposed || failed || retryTimer.current !== null) return;
      setLoadPhase('ready');
      setStatus('ready');
    };

    const onHlsPlaying = () => {
      if (disposed || failed || retryTimer.current !== null) return;
      if (prebuffering && !prebufferDone) {
        finishPrebuffer(false);
        return;
      }
      prebuffering = false;
      prebufferDone = true;
      awaitingRecoveryPlay = false;
      clearPrebufferTimers();
      skipPrebufferRef.current = null;
      setLoadPhase('ready');
      setStatus('ready');
    };

    const onHlsCanPlay = () => {
      if (disposed || failed || retryTimer.current !== null) return;
      // Do not cut prebuffering short on canplay; only help resume after post-start recovery.
      if (awaitingRecoveryPlay && prebufferDone && !prebuffering) {
        awaitingRecoveryPlay = false;
        startPlayback();
      }
    };

    const onNativeError = () =>
      recover(() => video.load(), 'Поток недоступен. Попробуйте ещё раз или откройте на сайте.');

    const attachHlsJs = () => {
      // Dynamic import keeps hls.js out of the initial auth screens.
      import('hls.js')
        .then((mod) => {
          if (disposed || failed) return;
          const Hls = mod.default;
          if (!Hls.isSupported()) {
            fail('Встроенный плеер не поддерживает воспроизведение этого потока.');
            return;
          }
          const hls = new Hls(buildHlsConfig(bufferPreset));
          hlsRef.current = hls;

          const reloadCurrentStream = () => {
            if (disposed || failed) return;
            destroyHls();
            clearPrebufferTimers();
            skipPrebufferRef.current = null;
            manifestParsed = false;
            prebuffering = false;
            prebufferDone = false;
            mediaErrorStateRef.current = { count: 0, lastAt: 0 };
            try {
              video.pause();
              video.removeAttribute('src');
              video.load();
            } catch {
              // ignore
            }
            attachHlsJs();
          };

          watchdogRecoverRef.current = () => {
            recover(
              () => reloadCurrentStream(),
              'Поток остановился. Попробуйте ещё раз или откройте на сайте.',
            );
          };

          hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
            if (disposed || failed || hlsRef.current !== hls) return;
            manifestParsed = true;
            const parsed = data.levels.map((l, i) => ({
              index: i,
              height: l.height,
              bitrate: l.bitrate,
            }));
            setLevels(parsed);
            setLevelsUseful(parsed.length > 1);
            beginPrebuffer();
          });

          hls.on(Hls.Events.FRAG_BUFFERED, (_evt, { frag }) => {
            if (disposed || failed || hlsRef.current !== hls) return;
            if (frag.type !== 'main' || frag.sn === 'initSegment') return;
            if (prebuffering && !prebufferDone) {
              checkPrebuffer();
            } else if (prebufferDone && retryTimer.current === null && !recoveryInFlight) {
              if (
                activeRef.current &&
                (controlsVisibleRef.current || statusRef.current !== 'ready')
              ) {
                const rounded = Math.round(getForwardBufferSeconds(video));
                setBufferedSeconds((prev) => (prev === rounded ? prev : rounded));
              }
              if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
                setLoadPhase('ready');
                setStatus('ready');
                if (awaitingRecoveryPlay) {
                  awaitingRecoveryPlay = false;
                  startPlayback();
                }
              }
            }
          });

          hls.on(Hls.Events.LEVEL_SWITCHED, (_evt, data) => {
            if (disposed || failed || hlsRef.current !== hls) return;
            if (hls.autoLevelEnabled) setCurrentLevel(-1);
            else setCurrentLevel(data.level);
          });

          hls.on(Hls.Events.ERROR, (_evt, data) => {
            if (
              disposed ||
              failed ||
              hlsRef.current !== hls ||
              !data.fatal ||
              retryTimer.current !== null ||
              recoveryInFlight
            ) {
              return;
            }
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              const code = data.response?.code;
              const nextRetry = retryCount.current + 1;
              const shouldRefresh =
                Boolean(onRefreshStreamRef.current) &&
                (isAuthOrExpiredHttpStatus(code) || nextRetry >= 2);
              recover(async () => {
                if (disposed || failed || hlsRef.current !== hls) return;
                if (shouldRefresh && onRefreshStreamRef.current) {
                  refreshingStreamRef.current = true;
                  let refreshed: string | null = null;
                  try {
                    refreshed = await onRefreshStreamRef.current().catch(() => null);
                    if (disposed || failed || hlsRef.current !== hls) return;
                    const freshUrl = typeof refreshed === 'string' ? refreshed.trim() : '';
                    if (freshUrl) {
                      activeUrl = freshUrl;
                      sessionUrlRef.current = { key: streamSession.key, url: freshUrl };
                      if (latestPropUrlRef.current !== freshUrl) {
                        silentRefreshedUrlRef.current = freshUrl;
                      }
                      manifestParsed = false;
                      prebuffering = false;
                      prebufferDone = false;
                      awaitingRecoveryPlay = false;
                      hls.loadSource(freshUrl);
                      return;
                    }
                  } finally {
                    refreshingStreamRef.current = false;
                  }
                }
                if (manifestParsed) hls.startLoad();
                else hls.loadSource(activeUrl);
              }, 'Поток недоступен (сеть или регион).');
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              const now = Date.now();
              const state = mediaErrorStateRef.current;
              if (now - state.lastAt > MEDIA_ERROR_ESCALATION_WINDOW_MS) {
                state.count = 0;
              }
              state.count += 1;
              state.lastAt = now;
              const attempt = state.count;
              if (attempt === 1) {
                recover(() => {
                  if (hlsRef.current === hls) hls.recoverMediaError();
                }, 'Не удалось восстановить поток.');
              } else if (attempt === 2) {
                recover(() => {
                  if (hlsRef.current === hls) {
                    hls.swapAudioCodec();
                    hls.recoverMediaError();
                  }
                }, 'Не удалось восстановить поток.');
              } else {
                recover(() => reloadCurrentStream(), 'Не удалось восстановить поток.');
              }
            } else {
              fail('Ошибка воспроизведения потока.');
            }
          });

          hls.loadSource(activeUrl);
          hls.attachMedia(video);
        })
        .catch(() => fail('Не удалось запустить видеоплеер.'));
    };

    if (nativeHls) {
      video.addEventListener('canplay', onNativePlayable);
      video.addEventListener('playing', onNativePlayable);
      video.addEventListener('loadedmetadata', startPlayback);
      video.addEventListener('error', onNativeError);
      video.src = sessionUrl;
    } else {
      video.addEventListener('canplay', onHlsCanPlay);
      video.addEventListener('playing', onHlsPlaying);
      video.addEventListener('progress', checkPrebuffer);
      attachHlsJs();
    }

    return () => {
      disposed = true;
      refreshingStreamRef.current = false;
      clearPrebufferTimers();
      clearRetry();
      skipPrebufferRef.current = null;
      watchdogRecoverRef.current = null;
      video.removeEventListener('canplay', onNativePlayable);
      video.removeEventListener('playing', onNativePlayable);
      video.removeEventListener('canplay', onHlsCanPlay);
      video.removeEventListener('playing', onHlsPlaying);
      video.removeEventListener('progress', checkPrebuffer);
      video.removeEventListener('loadedmetadata', startPlayback);
      video.removeEventListener('error', onNativeError);
      destroyHls();
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
        // ignore
      }
    };
  }, [streamSession.key, reloadNonce, bufferPreset, clearRetry, destroyHls]);

  // Reset fatal retry budget after 15 seconds of continuous stable playback.
  useEffect(() => {
    if (status !== 'ready' || !playing || rebuffering) return;
    const timer = window.setTimeout(() => {
      retryCount.current = 0;
      mediaErrorStateRef.current.count = 0;
    }, STABLE_PLAYBACK_RESET_MS);
    return () => window.clearTimeout(timer);
  }, [status, playing, rebuffering]);

  // Non-blocking rebuffering pill while playing.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || status !== 'ready' || !playing) {
      setRebuffering(false);
      return;
    }

    let waitTimer: number | null = null;
    const clearWait = () => {
      if (waitTimer !== null) {
        window.clearTimeout(waitTimer);
        waitTimer = null;
      }
    };
    const onStall = () => {
      if (waitTimer !== null) return;
      waitTimer = window.setTimeout(() => {
        waitTimer = null;
        setRebuffering(true);
      }, REBUFFER_DELAY_MS);
    };
    const onResume = () => {
      clearWait();
      setRebuffering(false);
    };

    video.addEventListener('waiting', onStall);
    video.addEventListener('stalled', onStall);
    video.addEventListener('playing', onResume);
    video.addEventListener('timeupdate', onResume);
    video.addEventListener('canplay', onResume);
    video.addEventListener('pause', onResume);

    return () => {
      clearWait();
      video.removeEventListener('waiting', onStall);
      video.removeEventListener('stalled', onStall);
      video.removeEventListener('playing', onResume);
      video.removeEventListener('timeupdate', onResume);
      video.removeEventListener('canplay', onResume);
      video.removeEventListener('pause', onResume);
    };
  }, [status, playing]);

  // Buffer & live-edge telemetry while ready and controls are visible (0 Hz re-renders when controls auto-hide!).
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !active || status !== 'ready' || !controlsVisible) return;

    const preset = BUFFER_PRESETS[bufferPreset];
    const sample = () => {
      const rounded = Math.round(getForwardBufferSeconds(video));
      setBufferedSeconds((prev) => (prev === rounded ? prev : rounded));
      const lag = getLiveLagSeconds(hlsRef.current, video);
      const nextBehind = !playing || (lag !== null && lag > preset.liveSyncDuration + 20);
      setBehindLive((prev) => (prev === nextBehind ? prev : nextBehind));
    };

    sample();
    const timer = window.setInterval(sample, TELEMETRY_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [active, status, playing, bufferPreset, controlsVisible]);

  // Self-healing stall watchdog while playing.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || status !== 'ready' || !playing) return;

    let lastVideoTime = video.currentTime;
    let stalledMs = 0;
    let lastNudgeMs = 0;
    let escalatedMedia = false;
    let escalatedReload = false;

    const resetStall = (time: number) => {
      lastVideoTime = time;
      stalledMs = 0;
      lastNudgeMs = 0;
      escalatedMedia = false;
      escalatedReload = false;
    };

    const onTimeUpdate = () => {
      if (Math.abs(video.currentTime - lastVideoTime) > 0.01) {
        resetStall(video.currentTime);
      }
    };

    const timer = window.setInterval(() => {
      if (video.paused || video.ended) return;
      const current = video.currentTime;
      if (Math.abs(current - lastVideoTime) > 0.01) {
        resetStall(current);
        return;
      }

      stalledMs += WATCHDOG_INTERVAL_MS;
      const hls = hlsRef.current;
      if (!hls) return;

      if (stalledMs >= WATCHDOG_RELOAD_MS && !escalatedReload) {
        escalatedReload = true;
        watchdogRecoverRef.current?.();
      } else if (stalledMs >= WATCHDOG_MEDIA_RECOVERY_MS && !escalatedMedia) {
        escalatedMedia = true;
        try {
          hls.recoverMediaError();
        } catch {
          // ignore
        }
      } else if (
        stalledMs >= WATCHDOG_NUDGE_MS &&
        stalledMs - lastNudgeMs >= WATCHDOG_NUDGE_COOLDOWN_MS
      ) {
        lastNudgeMs = stalledMs;
        const nextStart = findNextBufferedRangeStart(video);
        if (nextStart !== null) {
          try {
            let target = nextStart + 0.05;
            for (let i = 0; i < video.buffered.length; i += 1) {
              if (Math.abs(video.buffered.start(i) - nextStart) < 0.001) {
                if (video.buffered.end(i) - nextStart <= 0.05) target = nextStart;
                break;
              }
            }
            video.currentTime = target;
          } catch {
            // ignore
          }
        } else if (getForwardBufferSeconds(video) < 0.75) {
          try {
            hls.startLoad();
          } catch {
            // ignore
          }
        }
      }
    }, WATCHDOG_INTERVAL_MS);

    video.addEventListener('timeupdate', onTimeUpdate);
    return () => {
      window.clearInterval(timer);
      video.removeEventListener('timeupdate', onTimeUpdate);
    };
  }, [status, playing]);

  // Sync media state → UI
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    video.addEventListener('play', onPlay);
    video.addEventListener('playing', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onPause);
    return () => {
      video.removeEventListener('play', onPlay);
      video.removeEventListener('playing', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onPause);
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = muted;
    if (!muted && volume > 0) video.volume = volume;
  }, [muted, volume]);

  // Фон и короткие сигналы атмосферы не накладываются на звук трансляции.
  const audioReportId = useId();
  useEffect(() => {
    reportVideoAudible(audioReportId, playing && !muted && volume > 0);
    return () => reportVideoAudible(audioReportId, false);
  }, [audioReportId, playing, muted, volume]);

  // Fullscreen state sync
  useEffect(() => {
    const onFs = () => {
      const fsActive = document.fullscreenElement === shellRef.current;
      setFullscreen(fsActive);
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const shell = shellRef.current;
    if (!shell) return;
    if (document.fullscreenElement === shell) {
      document.exitFullscreen().catch(() => undefined);
    } else {
      shell.requestFullscreen().catch(() => undefined);
    }
  }, []);

  // №10: PiP — мини-плеер поверх всех окон (нативный Chromium API).
  const pipSupported =
    typeof document !== 'undefined' &&
    'pictureInPictureEnabled' in document &&
    document.pictureInPictureEnabled;
  const [pipActive, setPipActive] = useState(false);
  useEffect(() => {
    const reportPip = (next: boolean) => {
      setPipActive(next);
      window.dispatchEvent(new CustomEvent('sportsdesk-watch-pip', { detail: { active: next } }));
    };
    const onEnter = () => reportPip(true);
    const onLeave = () => reportPip(false);
    const video = videoRef.current;
    if (video) {
      video.addEventListener('enterpictureinpicture', onEnter);
      video.addEventListener('leavepictureinpicture', onLeave);
    }
    return () => {
      if (video) {
        video.removeEventListener('enterpictureinpicture', onEnter);
        video.removeEventListener('leavepictureinpicture', onLeave);
      }
      reportPip(false);
    };
  }, []);
  const togglePip = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (document.pictureInPictureElement) {
      document.exitPictureInPicture().catch(() => undefined);
    } else {
      video.requestPictureInPicture().catch(() => undefined);
    }
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || status !== 'ready') return;
    if (video.paused) {
      video.play().catch(() => setPlaying(false));
    } else {
      video.pause();
    }
  }, [status]);

  const toggleMute = useCallback(() => {
    setMuted((m) => !m);
  }, []);

  const setVolumeValue = useCallback((v: number) => {
    const clamped = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
    setVolume(clamped);
    writeVolume(clamped);
    if (clamped > 0) setMuted(false);
    if (clamped === 0) setMuted(true);
  }, []);

  const changeBufferPreset = useCallback((next: BufferPresetId) => {
    writeBufferPreset(next);
    retryCount.current = 0;
    mediaErrorStateRef.current = { count: 0, lastAt: 0 };
    setBufferPreset(next);
  }, []);

  const jumpToLive = useCallback(() => {
    const video = videoRef.current;
    if (!video || status !== 'ready') return;
    const syncPos = hlsRef.current?.liveSyncPosition;
    if (typeof syncPos === 'number' && Number.isFinite(syncPos)) {
      try {
        video.currentTime = syncPos;
      } catch {
        // ignore
      }
    } else if (video.buffered && video.buffered.length > 0) {
      try {
        const end = video.buffered.end(video.buffered.length - 1);
        const start = video.buffered.start(0);
        if (Number.isFinite(end) && Number.isFinite(start)) {
          const cushion = Math.min(activePreset.liveSyncDuration, Math.max(0, end - start));
          video.currentTime = Math.max(start, end - cushion);
        }
      } catch {
        // ignore
      }
    }
    setBehindLive(false);
    video.play().catch(() => setPlaying(false));
  }, [status, activePreset.liveSyncDuration]);

  const retry = useCallback(() => {
    retryCount.current = 0;
    mediaErrorStateRef.current = { count: 0, lastAt: 0 };
    setReloadNonce((n) => n + 1);
  }, []);

  const changeLevel = useCallback((index: number) => {
    const hls = hlsRef.current;
    if (!hls) return;
    setCurrentLevel(index);
    if (index === -1) {
      hls.currentLevel = -1;
      hls.nextLevel = -1;
    } else {
      hls.currentLevel = index;
    }
  }, []);

  // Auto-hide controls while playing (paused while a popover menu is open).
  const bumpControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    if (menuOpenRef.current) return;
    hideTimer.current = window.setTimeout(() => {
      if (!menuOpenRef.current) setControlsVisible(false);
    }, 3200);
  }, []);

  const onShellMouseMove = useCallback(() => {
    const now = Date.now();
    if (controlsVisibleRef.current && now - lastMouseBumpRef.current < MOUSE_BUMP_THROTTLE_MS) {
      return;
    }
    lastMouseBumpRef.current = now;
    bumpControls();
  }, [bumpControls]);

  const onMenuOpenChange = useCallback(
    (open: boolean) => {
      menuOpenRef.current = open;
      if (open) {
        setControlsVisible(true);
        if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      } else if (playing) {
        bumpControls();
      }
    },
    [playing, bumpControls],
  );

  useEffect(() => {
    if (!playing) {
      setControlsVisible(true);
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    } else {
      bumpControls();
    }
    return () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    };
  }, [playing, bumpControls]);

  const playable = status === 'ready';
  const showControls = status === 'loading' || status === 'ready';

  // Keyboard shortcuts work only while a stream is ready and the Watch route is active.
  useEffect(() => {
    if (!playable || !active) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        document.querySelector('[aria-modal="true"]') ||
        target?.closest('input, textarea, select, [contenteditable]')
      ) {
        return;
      }
      if (e.key === ' ' || e.code === 'Space') {
        if (target?.closest('button, a[href], [role="button"], [role="menuitemradio"]')) return;
        e.preventDefault();
        togglePlay();
        bumpControls();
      } else if (e.key === 'm' || e.key === 'M' || e.key === 'ь' || e.key === 'Ь') {
        toggleMute();
        bumpControls();
      } else if (e.key === 'f' || e.key === 'F' || e.key === 'а' || e.key === 'А') {
        toggleFullscreen();
      } else if (e.key === 'ArrowUp') {
        if (menuOpenRef.current) return;
        e.preventDefault();
        setVolumeValue(volumeRef.current + 0.1);
        bumpControls();
      } else if (e.key === 'ArrowDown') {
        if (menuOpenRef.current) return;
        e.preventDefault();
        setVolumeValue(volumeRef.current - 0.1);
        bumpControls();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, playable, togglePlay, toggleMute, toggleFullscreen, setVolumeValue, bumpControls]);

  const openSite = () => {
    openExternal(siteUrlForChannel(channel)).catch(() => undefined);
    onOpenSite();
  };

  const prebufferPercent = Math.min(
    100,
    Math.max(
      0,
      activePreset.prebufferSeconds > 0
        ? (bufferedSeconds / activePreset.prebufferSeconds) * 100
        : 100,
    ),
  );

  const showFoot = status !== 'idle' || subbarLeft != null || subbarActions != null;

  return (
    <div className="watch-player-pane">
      <div
        ref={shellRef}
        className={`watch-player-shell scheme-dark${fullscreen ? ' is-fullscreen' : ''}${controlsVisible ? '' : ' hide-controls'}`}
        onMouseMove={onShellMouseMove}
        onMouseLeave={() => {
          if (playing && !menuOpenRef.current) setControlsVisible(false);
        }}
      >
        <div
          className={`watch-player-canvas scheme-dark${playable ? ' is-interactive' : ''}`}
          onClick={playable ? togglePlay : undefined}
          role="presentation"
        >
          <video
            ref={videoRef}
            className="watch-video"
            playsInline
            muted={muted}
            controls={false}
            onContextMenu={(e) => e.preventDefault()}
          />

          {status === 'ready' && rebuffering && (
            <div className="watch-rebuffering-pill" role="status" aria-live="polite">
              <Loader2 size={15} className="spin" aria-hidden />
              <span>Буферизация…</span>
            </div>
          )}

          {status !== 'ready' && (
            <div className="watch-player-overlay">
              {status === 'loading' && loadPhase === 'connecting' && (
                <div className="watch-row-center">
                  <Loader2 size={26} className="spin" aria-hidden />
                  <span>Подключаем поток…</span>
                </div>
              )}
              {status === 'loading' && loadPhase === 'prebuffering' && (
                <div className="watch-prebuffer" onClick={(e) => e.stopPropagation()}>
                  <div className="watch-row-center">
                    <Loader2 size={22} className="spin" aria-hidden />
                    <span>
                      Набираем буфер… {Math.floor(bufferedSeconds)} /{' '}
                      {activePreset.prebufferSeconds} с
                    </span>
                  </div>
                  <div
                    className="watch-prebuffer-track"
                    role="progressbar"
                    aria-label="Набор буфера"
                    aria-valuemin={0}
                    aria-valuemax={activePreset.prebufferSeconds}
                    aria-valuenow={Math.min(
                      activePreset.prebufferSeconds,
                      Math.floor(bufferedSeconds),
                    )}
                  >
                    <div
                      className="watch-prebuffer-fill"
                      style={{ width: `${prebufferPercent}%` }}
                    />
                  </div>
                  <Button
                    small
                    variant="quiet"
                    onClick={(e) => {
                      e.stopPropagation();
                      skipPrebufferRef.current?.();
                    }}
                  >
                    Смотреть сейчас
                  </Button>
                </div>
              )}
              {status === 'idle' && (
                <EmptyState
                  className="watch-player-idle"
                  icon={<WifiOff size={20} aria-hidden />}
                  message="Для этого канала нет потока."
                  action={
                    <Button icon={<ExternalLink size={15} aria-hidden />} onClick={openSite}>
                      Открыть на сайте
                    </Button>
                  }
                />
              )}
              {status === 'error' && (
                <EmptyState
                  className="watch-player-error"
                  tone="error"
                  title="Не удалось воспроизвести поток"
                  icon={<AlertTriangle size={20} aria-hidden />}
                  message={error ?? 'Попробуйте ещё раз.'}
                  action={
                    <Button
                      variant="primary"
                      icon={<RefreshCw size={15} aria-hidden />}
                      onClick={retry}
                    >
                      Повторить
                    </Button>
                  }
                />
              )}
            </div>
          )}

          <Badge className="watch-player-title">
            <Tv size={14} aria-hidden />
            <span>{channel.title}</span>
          </Badge>

          {showControls && (
            <PlayerControls
              status={status}
              playing={playing}
              muted={muted}
              volume={volume}
              fullscreen={fullscreen}
              pipSupported={pipSupported}
              pipActive={pipActive}
              levels={levels}
              currentLevel={currentLevel}
              levelsUseful={levelsUseful}
              usingHlsJs={usingHlsJs}
              bufferedSeconds={bufferedSeconds}
              behindLive={behindLive}
              bufferPreset={bufferPreset}
              onTogglePlay={togglePlay}
              onToggleMute={toggleMute}
              onVolume={setVolumeValue}
              onToggleFullscreen={toggleFullscreen}
              onTogglePip={togglePip}
              onLevel={changeLevel}
              onBufferPreset={changeBufferPreset}
              onJumpToLive={jumpToLive}
              onMenuOpenChange={onMenuOpenChange}
            />
          )}
        </div>
      </div>

      {showFoot && (
        <div
          className={
            status !== 'idle'
              ? 'watch-player-foot watch-infobar'
              : 'watch-infobar watch-infobar--idle'
          }
        >
          {subbarLeft && <div className="watch-infobar-left">{subbarLeft}</div>}
          <div className="watch-infobar-right">
            {status !== 'idle' && (
              <Button
                variant="quiet"
                small
                icon={<ExternalLink size={13} aria-hidden />}
                onClick={onOpenSitePage}
              >
                Открыть канал на сайте
              </Button>
            )}
            {subbarActions}
          </div>
        </div>
      )}
    </div>
  );
}
