import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './FileOpenDialog.css';
import './ImagePicker.css';

interface RecentImage {
  path: string;
  name: string;
  cloud_only: boolean;
}

interface RecentImages {
  images: RecentImage[];
  denied: string[];
}

interface ImagePickerProps {
  onPick: (path: string) => void;
  onClose: () => void;
}

/** 1 行に並べる数（ImagePicker.css の grid-template-columns と同じ） */
const COLUMNS = 4;
/** 縮小画像の長い辺（px）。一覧の枠を Retina で埋める大きさ */
const THUMBNAIL_SIZE = 400;

/** 縮小画像。見える所に来たら読む */
function Thumbnail({ image }: { image: RecentImage }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const el = ref.current;
    // iCloud にしか無い画像は、縮小表示のためだけにダウンロードさせない（名前だけ出す）
    if (!el || image.cloud_only) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      invoke<ArrayBuffer>('image_thumbnail', { path: image.path, size: THUMBNAIL_SIZE })
        .then((bytes) => {
          if (cancelled) return;
          objectUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
          setUrl(objectUrl);
        })
        .catch(() => {}); // 読めなければ名前のまま
    }, { rootMargin: '200px' });
    observer.observe(el);
    return () => {
      cancelled = true;
      observer.disconnect();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [image]);

  return url
    ? <img src={url} alt={image.name} draggable={false} />
    : <span ref={ref} className="imagepicker-item-name">{image.name}</span>;
}

/** 最近の画像から選ぶ一覧（spec/images.md）。開いているあいだだけマウントする */
export default function ImagePicker({ onPick, onClose }: ImagePickerProps) {
  const [recent, setRecent] = useState<RecentImages | null>(null);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const selectedRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);

  useEffect(() => {
    inputRef.current?.focus();
    let cancelled = false;
    invoke<RecentImages>('recent_images')
      .catch((err) => {
        console.error('Failed to list images:', err);
        return { images: [], denied: [] };
      })
      .then((result) => {
        if (cancelled) return;
        setRecent(result);
        // アクセスの許可の画面に答えたあとも、そのまま打てるように
        inputRef.current?.focus();
      });
    return () => { cancelled = true; };
  }, []);

  const items = useMemo(() => {
    // macOS のファイル名は濁点が分かれていることがあるので、そろえてから比べる
    const q = query.trim().normalize('NFC').toLowerCase();
    return (recent?.images ?? []).filter((image) => image.name.normalize('NFC').toLowerCase().includes(q));
  }, [recent, query]);

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  const move = (delta: number) => {
    setSelectedIndex((i) => (i + delta < 0 || i + delta >= items.length ? i : i + delta));
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (composingRef.current) return;
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -COLUMNS, ArrowDown: COLUMNS };
    if (e.key in steps) {
      e.preventDefault();
      move(steps[e.key]);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (items[selectedIndex]) onPick(items[selectedIndex].path);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      // App の Esc（環境設定でオンなら Sate ごと隠す）に渡さない（FileOpenDialog と同じ）
      e.stopPropagation();
      onClose();
    }
  };

  return (
    <div className="fileopen-overlay" onClick={onClose}>
      <div className="fileopen-panel imagepicker-panel" onClick={(e) => e.stopPropagation()} onKeyDown={handleKeyDown}>
        <div className="fileopen-search">
          <input
            ref={inputRef}
            className="fileopen-search-input"
            type="text"
            placeholder="検索…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { setTimeout(() => { composingRef.current = false; }, 50); }}
          />
        </div>
        {items.length > 0 ? (
          <div className="imagepicker-grid">
            {items.map((image, i) => (
              <div
                key={image.path}
                ref={i === selectedIndex ? selectedRef : null}
                className={`imagepicker-item${i === selectedIndex ? ' imagepicker-item--selected' : ''}`}
                onClick={() => onPick(image.path)}
                onMouseMove={() => setSelectedIndex(i)}
              >
                <Thumbnail image={image} />
              </div>
            ))}
          </div>
        ) : (
          <div className="fileopen-empty">{!recent ? '画像を探しています…' : '画像が見つかりません'}</div>
        )}
        <div className="imagepicker-footer">
          <div className="imagepicker-footer-name">{items[selectedIndex]?.name}</div>
          {recent && recent.denied.length > 0 && (
            <div>
              {recent.denied.join('・')}は、アクセスの許可が無いので出していません（システム設定 → プライバシーとセキュリティ → ファイルとフォルダ）
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
