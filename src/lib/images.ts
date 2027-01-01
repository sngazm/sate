/**
 * 文章に挿入した画像（spec/images.md）。
 *
 * 画像は vault の attachments/ に「文章のファイル名-連番」で置き、本文には普通の Markdown の画像リンクを書く。
 * 形式の変換（HEIC → JPEG など）と縮小は Rust（src-tauri/src/images.rs）がする。
 */
import { exists, mkdir, readDir, readFile } from '@tauri-apps/plugin-fs';
import { invoke } from '@tauri-apps/api/core';
import { writeVaultImage } from './vaultWrite';

export const ATTACHMENTS_DIR = 'attachments';

/** 挿入する画像。ファイルのパスか、貼り付けた中身 */
export type ImageSource = { path: string } | { data: Blob };

/** Markdown の画像。1 番目のグループがリンク先 */
const IMAGE_MARKDOWN = /!\[[^\]]*\]\((<[^>\n]*>|[^)\s]*)(?:\s+"[^"]*")?\)/g;

/** 画像を取り除いた（または別の文字に置き換えた）本文。文字数・一覧・検索・Rewind に画像のリンクを出さないために使う */
export function replaceImages(markdown: string, replacement = ''): string {
  return markdown.replace(IMAGE_MARKDOWN, replacement);
}

/** 本文で使っている attachments/ の画像（vault からの相対パス、重複なし）。コードブロックの中は見ない */
export function attachmentsIn(markdown: string): string[] {
  const text = markdown.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm, '');
  const found = new Set<string>();
  for (const m of text.matchAll(IMAGE_MARKDOWN)) {
    const path = localPath(m[1].replace(/^<|>$/g, ''));
    if (path?.startsWith(`${ATTACHMENTS_DIR}/`)) found.add(path);
  }
  return [...found];
}

/** 画像のリンク先を vault からの相対パスにする。http: などの URL や絶対パスは null */
export function localPath(src: string): string | null {
  if (!src || src.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(src)) return null;
  try {
    return decodeURIComponent(src).replace(/^\.\//, '');
  } catch {
    return src;
  }
}

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  heic: 'image/heic', svg: 'image/svg+xml', bmp: 'image/bmp',
};

export interface LoadedImage {
  url: string;
  width: number;
  height: number;
}

async function decode(bytes: Uint8Array<ArrayBuffer>, extension: string): Promise<LoadedImage> {
  const url = URL.createObjectURL(new Blob([bytes], { type: MIME[extension] ?? '' }));
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
  return { url, width: img.naturalWidth, height: img.naturalHeight };
}

// 挿入したばかりの画像。本文に入った瞬間から大きさが決まっているように、読み込み済みのものを渡す
// （あとから画像が出ると、書いている行が下へずれる）
const justInserted = new Map<string, LoadedImage>();

export function takeJustInserted(fullPath: string): LoadedImage | null {
  const loaded = justInserted.get(fullPath) ?? null;
  justInserted.delete(fullPath);
  return loaded;
}

export async function loadImage(fullPath: string): Promise<LoadedImage> {
  const extension = fullPath.slice(fullPath.lastIndexOf('.') + 1).toLowerCase();
  return decode(new Uint8Array(await readFile(fullPath)), extension);
}

/** 中身の先頭から拡張子を決める。Rust が返すのはこの 4 つだけ */
function extensionOf(bytes: Uint8Array): string {
  if (bytes[0] === 0xff) return 'jpg';
  if (bytes[0] === 0x89) return 'png';
  if (bytes[0] === 0x47) return 'gif';
  return 'webp';
}

// 続けて貼ったときに同じ番号を取り合わないよう、1 つずつ保存する
let queue: Promise<unknown> = Promise.resolve();

/** 画像を vault に保存し、本文に書くリンク先を返す */
export function saveImage(vaultDir: string, fileName: string, source: ImageSource): Promise<string> {
  const result = queue.then(async () => {
    const converted = 'path' in source
      ? await invoke<ArrayBuffer>('import_image_file', { path: source.path })
      : await invoke<ArrayBuffer>('import_image_data', new Uint8Array(await source.data.arrayBuffer()));
    const bytes = new Uint8Array(converted);
    const extension = extensionOf(bytes);
    // 表示できないものを vault に置かないよう、先に読めることを確かめる
    const loaded = await decode(bytes, extension);

    const dir = `${vaultDir}/${ATTACHMENTS_DIR}`;
    if (!(await exists(dir))) await mkdir(dir, { recursive: true });
    // リンクに書くと特別な意味になる文字と空白は - にする（日付と連番のファイル名ならそのまま）
    const base = fileName.replace(/\.md$/, '').replace(/[\s#?%()[\]<>^|\\:*"&]+/g, '-');
    let number = 1;
    for (const { name } of await readDir(dir)) {
      if (!name.startsWith(`${base}-`)) continue;
      const m = name.slice(base.length + 1).match(/^(\d+)\.[^.]+$/);
      if (m) number = Math.max(number, parseInt(m[1], 10) + 1);
    }
    const src = `${ATTACHMENTS_DIR}/${base}-${number}.${extension}`;
    await writeVaultImage(`${vaultDir}/${src}`, bytes);
    justInserted.set(`${vaultDir}/${src}`, loaded);
    return src;
  });
  queue = result.catch(() => {});
  return result;
}
