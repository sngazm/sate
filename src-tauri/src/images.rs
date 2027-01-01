//! 画像の挿入（spec/images.md）。最近の画像の一覧、縮小表示、保存する形式への変換、公開用の画像の用意。
//!
//! 画像の読み書きは macOS の ImageIO を使う（HEIC が読めて、JPEG の画質を落とさずに位置情報だけを外せる）。
//! vault への書き込みはここではしない。変換した中身を画面の JS に返し、`src/lib/vaultWrite.ts` が書く。

use std::os::macos::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use objc2_core_foundation::{
    kCFNull, CFBoolean, CFData, CFDictionary, CFMutableData, CFNumber, CFRetained, CFString, CFType,
};
use objc2_image_io::{
    kCGImageDestinationLossyCompressionQuality, kCGImageMetadataShouldExcludeGPS, kCGImagePropertyGPSDictionary,
    kCGImageSourceCreateThumbnailFromImageAlways, kCGImageSourceCreateThumbnailWithTransform,
    kCGImageSourceThumbnailMaxPixelSize, CGImageDestination, CGImageSource,
};
use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::AppHandle;

/// 一覧に出す画像の数の上限（新しい順）
const RECENT_LIMIT: usize = 400;
/// 一覧に出す拡張子。ImageIO で読めて、写真やスクリーンショットとして使われるもの
const IMAGE_EXTENSIONS: [&str; 11] = ["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "avif", "tif", "tiff", "bmp"];
/// iCloud などにあって、この Mac にはまだ中身が無いファイルの印（sys/stat.h の SF_DATALESS）
const SF_DATALESS: u32 = 0x4000_0000;

#[derive(Serialize)]
pub struct RecentImage {
    path: String,
    name: String,
    /// 中身がまだこの Mac に無い。縮小表示のためだけにダウンロードさせない
    cloud_only: bool,
    #[serde(skip)]
    added: u128,
}

#[derive(Serialize)]
pub struct RecentImages {
    images: Vec<RecentImage>,
    /// 読めなかったフォルダの名前（macOS のアクセス許可を断ったときなど）
    denied: Vec<String>,
}

/// デスクトップ・ダウンロード・スクリーンショットの保存先にある画像を、新しい順に返す。サブフォルダは見ない。
/// 初めて読むときは macOS がフォルダごとにアクセスの許可を求め、答えるまでここで待つ（メインスレッドでは動かさない）
#[tauri::command(async)]
pub fn recent_images(app: AppHandle) -> Result<RecentImages, String> {
    crate::dive::allow_permission_prompt(&app, list_recent_images)
}

fn list_recent_images() -> Result<RecentImages, String> {
    let home = PathBuf::from(std::env::var_os("HOME").ok_or("ホームフォルダが分かりません")?);
    let mut folders = vec![
        (home.join("Desktop"), "デスクトップ".to_string()),
        (home.join("Downloads"), "ダウンロード".to_string()),
    ];
    if let Some(dir) = screenshot_folder(&home) {
        if folders.iter().all(|(known, _)| *known != dir) {
            let name = dir.file_name().map_or_else(|| dir.to_string_lossy(), |n| n.to_string_lossy()).into_owned();
            folders.push((dir, name));
        }
    }

    let mut images = Vec::new();
    let mut denied = Vec::new();
    for (dir, name) in folders {
        match std::fs::read_dir(&dir) {
            Ok(entries) => images.extend(entries.flatten().filter_map(|entry| recent_image(&entry.path()))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => denied.push(name),
        }
    }
    images.sort_by(|a, b| b.added.cmp(&a.added));
    images.truncate(RECENT_LIMIT);
    Ok(RecentImages { images, denied })
}

/// スクリーンショットの保存先。変えていなければ `None`（デスクトップ）
fn screenshot_folder(home: &Path) -> Option<PathBuf> {
    let out = Command::new("/usr/bin/defaults").args(["read", "com.apple.screencapture", "location"]).output().ok()?;
    let location = String::from_utf8(out.stdout).ok()?;
    let location = location.trim().trim_end_matches('/');
    if !out.status.success() || location.is_empty() {
        return None;
    }
    Some(match location.strip_prefix("~/") {
        Some(rest) => home.join(rest),
        None => PathBuf::from(location),
    })
}

fn recent_image(path: &Path) -> Option<RecentImage> {
    let name = path.file_name()?.to_str()?.to_string();
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    if name.starts_with('.') || !IMAGE_EXTENSIONS.contains(&extension.as_str()) {
        return None;
    }
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    // ダウンロードしたファイルは、更新日時が元のまま古いことがある
    let millis = |time: std::io::Result<SystemTime>| {
        time.ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis())
    };
    Some(RecentImage {
        path: path.to_str()?.to_string(),
        name,
        cloud_only: meta.st_flags() & SF_DATALESS != 0,
        added: millis(meta.created()).max(millis(meta.modified())),
    })
}

/// 一覧に出す縮小画像（JPEG）
#[tauri::command(async)]
pub fn image_thumbnail(path: String, size: i32) -> Result<Response, String> {
    let source = open(&read(Path::new(&path))?)?;
    let options = dictionary(&[
        (unsafe { kCGImageSourceCreateThumbnailFromImageAlways }, CFBoolean::new(true).as_ref()),
        (unsafe { kCGImageSourceCreateThumbnailWithTransform }, CFBoolean::new(true).as_ref()),
        (unsafe { kCGImageSourceThumbnailMaxPixelSize }, CFNumber::new_i32(size).as_ref()),
    ]);
    let image = unsafe { source.thumbnail_at_index(source.primary_image_index(), Some(&options)) }
        .ok_or("縮小画像を作れませんでした")?;
    encode("public.jpeg", |destination| unsafe { destination.add_image(&image, None) }).map(Response::new)
}

/// 画像ファイルを読み、vault に保存する形式にして返す
#[tauri::command(async)]
pub fn import_image_file(path: String) -> Result<Response, String> {
    to_storable(read(Path::new(&path))?).map(Response::new)
}

/// 貼り付けた画像の中身を受け取り、vault に保存する形式にして返す
#[tauri::command(async)]
pub fn import_image_data(request: Request<'_>) -> Result<Response, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("画像の中身がありません".into());
    };
    to_storable(bytes.clone()).map(Response::new)
}

fn read(path: &Path) -> Result<Vec<u8>, String> {
    std::fs::read(path).map_err(|e| format!("画像を読めませんでした（{}）: {e}", path.display()))
}

/// ブラウザや Obsidian でそのまま表示できる形式は何もしない。
/// TIFF と BMP は PNG に、それ以外（HEIC など）は JPEG にする
fn to_storable(bytes: Vec<u8>) -> Result<Vec<u8>, String> {
    let is_webp = bytes.len() > 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP";
    if bytes.starts_with(b"\xFF\xD8\xFF") || bytes.starts_with(b"\x89PNG") || bytes.starts_with(b"GIF8") || is_webp {
        return Ok(bytes);
    }
    let lossless = bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*") || bytes.starts_with(b"BM");
    let source = open(&bytes)?;
    let index = unsafe { source.primary_image_index() };
    if lossless {
        return encode("public.png", |destination| unsafe { destination.add_image_from_source(&source, index, None) });
    }
    let quality = CFNumber::new_f64(0.9);
    let options = dictionary(&[(unsafe { kCGImageDestinationLossyCompressionQuality }, quality.as_ref())]);
    encode("public.jpeg", |destination| unsafe { destination.add_image_from_source(&source, index, Some(&options)) })
}

/// 公開する記事で使っている画像を、位置情報を外して `dir` に写す。`images` は vault からの相対パス。
/// 一つでも用意できなければエラーにして、公開を止める（画像の欠けた記事や、撮影場所の入った画像を出さない）
pub fn prepare_for_publish(vault: &Path, images: &[String], dir: &Path) -> Result<(), String> {
    for image in images {
        let relative = Path::new(image);
        if relative.components().any(|c| !matches!(c, Component::Normal(_))) {
            return Err(format!("画像の場所が正しくありません: {image}"));
        }
        let name = relative.file_name().ok_or_else(|| format!("画像の場所が正しくありません: {image}"))?;
        let bytes = without_location(read(&vault.join(relative))?).map_err(|e| format!("{image}: {e}"))?;
        std::fs::write(dir.join(name), bytes).map_err(|e| format!("公開用の画像の書き出しに失敗: {e}"))?;
    }
    Ok(())
}

/// 位置情報（GPS）を外す。入っていなければ元のまま返す
fn without_location(bytes: Vec<u8>) -> Result<Vec<u8>, String> {
    let source = open(&bytes)?;
    if !has_location(&source) {
        return Ok(bytes);
    }
    let image_type = unsafe { source.r#type() }.ok_or("画像の形式が分かりません")?.to_string();
    let clean = |bytes: &Vec<u8>| open(bytes).is_ok_and(|source| !has_location(&source));

    // まず、画像を圧縮し直さずにメタデータだけを書き換える
    let exclude = dictionary(&[(unsafe { kCGImageMetadataShouldExcludeGPS }, CFBoolean::new(true).as_ref())]);
    let copied = write(&image_type, |destination| unsafe {
        destination.copy_image_source(&source, Some(&exclude), std::ptr::null_mut())
    });
    if let Some(copied) = copied.ok().filter(clean) {
        return Ok(copied);
    }
    // だめなら圧縮し直す
    let null: &CFType = unsafe { kCFNull }.ok_or("kCFNull が無い")?.as_ref();
    let quality = CFNumber::new_f64(0.9);
    let options = dictionary(&[
        (unsafe { kCGImagePropertyGPSDictionary }, null),
        (unsafe { kCGImageDestinationLossyCompressionQuality }, quality.as_ref()),
    ]);
    encode(&image_type, |destination| unsafe { destination.add_image_from_source(&source, 0, Some(&options)) })
        .ok()
        .filter(clean)
        .ok_or_else(|| "画像から撮影場所の情報を外せませんでした".into())
}

fn has_location(source: &CGImageSource) -> bool {
    (0..unsafe { source.count() }).any(|index| {
        unsafe { source.properties_at_index(index, None) }.is_some_and(|properties| {
            let properties: &CFDictionary<CFString, CFType> = unsafe { properties.cast_unchecked() };
            properties.contains_key(unsafe { kCGImagePropertyGPSDictionary })
        })
    })
}

fn open(bytes: &[u8]) -> Result<CFRetained<CGImageSource>, String> {
    unsafe { CGImageSource::with_data(&CFData::from_bytes(bytes), None) }
        .filter(|source| unsafe { source.count() } > 0)
        .ok_or_else(|| "画像として読めませんでした".into())
}

fn encode(image_type: &str, add: impl FnOnce(&CGImageDestination)) -> Result<Vec<u8>, String> {
    write(image_type, |destination| {
        add(destination);
        unsafe { destination.finalize() }
    })
}

/// `fill` は書き終えたら true を返す
fn write(image_type: &str, fill: impl FnOnce(&CGImageDestination) -> bool) -> Result<Vec<u8>, String> {
    let data = CFMutableData::new(None, 0).ok_or("メモリが足りません")?;
    let destination = unsafe { CGImageDestination::with_data(&data, &CFString::from_str(image_type), 1, None) }
        .ok_or_else(|| format!("この形式では書き出せません: {image_type}"))?;
    if fill(&destination) {
        Ok(data.to_vec())
    } else {
        Err("画像を変換できませんでした".into())
    }
}

fn dictionary(entries: &[(&CFString, &CFType)]) -> CFRetained<CFDictionary> {
    let (keys, values): (Vec<&CFString>, Vec<&CFType>) = entries.iter().copied().unzip();
    let dictionary = CFDictionary::<CFString, CFType>::from_slices(&keys, &values);
    unsafe { CFRetained::cast_unchecked(dictionary) }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2x2 の PNG
    fn png() -> Vec<u8> {
        let source = open(BMP).unwrap();
        encode("public.png", |d| unsafe { d.add_image_from_source(&source, 0, None) }).unwrap()
    }

    /// 1x1、24bit の BMP
    const BMP: &[u8] = &[
        b'B', b'M', 58, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0, 40, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 24, 0, 0, 0, 0, 0,
        4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 40, 90, 200, 0,
    ];

    fn with_location(image_type: &str) -> Vec<u8> {
        let source = open(BMP).unwrap();
        let latitude = CFNumber::new_f64(35.68);
        let north = CFString::from_str("N");
        let gps = dictionary(&[
            (&CFString::from_str("Latitude"), latitude.as_ref()),
            (&CFString::from_str("LatitudeRef"), north.as_ref()),
        ]);
        let options = dictionary(&[(unsafe { kCGImagePropertyGPSDictionary }, gps.as_ref())]);
        encode(image_type, |d| unsafe { d.add_image_from_source(&source, 0, Some(&options)) }).unwrap()
    }

    #[test]
    fn strips_location() {
        for image_type in ["public.jpeg", "public.png", "public.heic"] {
            let tagged = with_location(image_type);
            assert!(has_location(&open(&tagged).unwrap()), "{image_type}: 位置情報付きの画像を作れていない");
            let clean = without_location(tagged).unwrap();
            assert!(!has_location(&open(&clean).unwrap()), "{image_type}: 位置情報が残っている");
        }
    }

    #[test]
    fn converts_only_what_browsers_cannot_show() {
        let png = png();
        assert_eq!(to_storable(png.clone()).unwrap(), png);
        assert!(to_storable(BMP.to_vec()).unwrap().starts_with(b"\x89PNG"));
        assert!(to_storable(with_location("public.heic")).unwrap().starts_with(b"\xFF\xD8\xFF"));
        assert!(to_storable(b"not an image".to_vec()).is_err());
    }

    #[test]
    fn publish_rejects_paths_outside_the_vault() {
        let dir = std::env::temp_dir();
        for path in ["../secret.png", "/etc/passwd", "attachments/../../secret.png"] {
            assert!(prepare_for_publish(&dir, &[path.to_string()], &dir).is_err());
        }
    }
}
