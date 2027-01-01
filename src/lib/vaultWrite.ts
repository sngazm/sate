import { writeFile, writeTextFile, remove } from '@tauri-apps/plugin-fs';

/**
 * vault（ユーザーの .md と、挿入した画像）を書き換える処理は、すべてこのモジュールを通す。
 * 書き換える場所を一か所に集めて、どこから vault が変わりうるかを追えるようにする（2026-06 のデータ消失の教訓）。
 * @tauri-apps/plugin-fs の書き込み系は、eslint（no-restricted-imports）でここ以外から使えない。
 */

export async function writeVaultFile(path: string, content: string): Promise<void> {
  await writeTextFile(path, content);
}

/** 画像を新しく置く。同じ名前のファイルがあれば上書きせずに失敗する */
export async function writeVaultImage(path: string, bytes: Uint8Array): Promise<void> {
  await writeFile(path, bytes, { createNew: true });
}

export async function removeVaultFile(path: string): Promise<void> {
  await remove(path);
}
