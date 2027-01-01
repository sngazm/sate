import { useEffect, useRef, useState } from 'react';
import { useTimer } from '../hooks/useTimer';
import './Timer.css';

const PRESETS = [5, 10, 15, 20, 25];
const EXTEND_OPTIONS = [1, 2, 3, 4, 5];

function formatTime(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

interface TimerProps {
  /** 一覧や環境設定などが上に重なっている。そのあいだの Esc は、重なっているほうを閉じるのに使う */
  covered: boolean;
}

export default function Timer({ covered }: TimerProps) {
  const {
    mode,
    remainingSeconds,
    openSetting,
    closeSetting,
    start,
    extend,
    end,
  } = useTimer();

  const [mouseActive, setMouseActive] = useState(false);
  const [minuteFlash, setMinuteFlash] = useState(false);
  const prevRemainingRef = useRef<number | null>(null);

  useEffect(() => {
    let mouseTimer: number | undefined;
    // タイマー非表示時の起点座標。ここから50px以上動いたら初めて表示する。
    let anchor: { x: number; y: number } | null = null;

    const onMouseMove = (e: MouseEvent) => {
      if (anchor === null) {
        anchor = { x: e.clientX, y: e.clientY };
        return;
      }
      const dx = e.clientX - anchor.x;
      const dy = e.clientY - anchor.y;
      if (dx * dx + dy * dy < 50 * 50) return;

      setMouseActive(true);
      if (mouseTimer !== undefined) window.clearTimeout(mouseTimer);
      mouseTimer = window.setTimeout(() => {
        setMouseActive(false);
        // 次回また50px動かないと出ないように起点をリセット
        anchor = null;
      }, 4000);
    };

    window.addEventListener('mousemove', onMouseMove);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      if (mouseTimer !== undefined) window.clearTimeout(mouseTimer);
    };
  }, []);

  useEffect(() => {
    const prev = prevRemainingRef.current;
    prevRemainingRef.current = remainingSeconds;

    if (prev === null) return;
    if (remainingSeconds <= 0) return;
    if (prev % 60 !== 0 && remainingSeconds % 60 === 0) {
      setMinuteFlash(true);
      window.setTimeout(() => setMinuteFlash(false), 3000);
    }
  }, [remainingSeconds]);

  // Esc で設定パネルを閉じる。本文や App の Esc（環境設定でオンなら Sate ごと隠す）より先に受けて、そちらへは渡さない
  useEffect(() => {
    if (mode !== 'setting' || covered) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // IME の変換を取り消す Esc は IME に任せる
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      closeSetting();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [mode, covered, closeSetting]);

  const isRunning = mode === 'running' || mode === 'extending';
  const showCountdown = isRunning && (mouseActive || minuteFlash);

  return (
    <>
      {/* 設定パネルの外側を押したらキャンセル。本文の上に敷いて、余白クリックとして本文へ届かないようにする */}
      {mode === 'setting' && (
        <div
          className="timer-setting-backdrop"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            closeSetting();
          }}
        />
      )}
      {/* 押しても本文からフォーカスを取らない。閉じたらそのまま書き続けられるようにする */}
      <div className="timer-anchor" onMouseDown={(e) => e.preventDefault()}>
        {mode === 'idle' && (
          <button
            className="timer-clock-btn"
            onClick={(e) => {
              e.stopPropagation();
              openSetting();
            }}
            aria-label="タイマーを設定"
            title="タイマーを設定"
          >
            <ClockIcon />
          </button>
        )}

        {mode === 'setting' && (
          <div className="timer-setting" onClick={(e) => e.stopPropagation()}>
            <div className="timer-setting-label">タイマー</div>
            <div className="timer-setting-options">
              {PRESETS.map((m) => (
                <button
                  key={m}
                  className="timer-preset-btn"
                  onClick={() => start(m)}
                >
                  {m}分
                </button>
              ))}
            </div>
            <button className="timer-setting-cancel" onClick={closeSetting}>
              キャンセル
            </button>
          </div>
        )}

        {isRunning && (
          <div
            className={`timer-countdown${showCountdown ? ' is-visible' : ''}`}
          >
            {formatTime(remainingSeconds)}
          </div>
        )}
      </div>

      {mode === 'completed' && (
        <div className="timer-modal-overlay" onClick={(e) => e.stopPropagation()}>
          <div className="timer-modal">
            <div className="timer-modal-title">タイマー終了</div>
            <div className="timer-modal-sub">続けますか？</div>
            <div className="timer-modal-extend">
              {EXTEND_OPTIONS.map((m) => (
                <button
                  key={m}
                  className="timer-modal-btn"
                  onClick={() => extend(m)}
                >
                  +{m}分
                </button>
              ))}
            </div>
            <button
              className="timer-modal-btn timer-modal-end"
              onClick={end}
            >
              セッション終了
            </button>
          </div>
        </div>
      )}

      {mode === 'finished' && (
        <div className="timer-modal-overlay" onClick={(e) => e.stopPropagation()}>
          <div className="timer-modal">
            <div className="timer-modal-title">タイマー終了</div>
            <div className="timer-modal-sub">お疲れさまでした</div>
            <button
              className="timer-modal-btn timer-modal-end"
              onClick={end}
              autoFocus
            >
              OK
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function ClockIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15 14" />
    </svg>
  );
}
