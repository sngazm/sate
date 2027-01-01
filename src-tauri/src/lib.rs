use std::process::Command;
#[cfg(not(target_os = "macos"))]
use tauri::Manager;

#[cfg(target_os = "macos")]
mod biometric;
#[cfg(target_os = "macos")]
mod dive;
#[cfg(target_os = "macos")]
mod images;

/// 指定したファイルを Finder で表示する（`open -R`）。
#[tauri::command]
fn reveal_in_finder(path: String) -> Result<(), String> {
    let status = std::process::Command::new("open")
        .arg("-R")
        .arg(&path)
        .status()
        .map_err(|e| format!("Finder の起動に失敗: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("Finder で表示できませんでした: {path}"))
    }
}

/// ユーザーが設定した公開コマンドを実行する。
///
/// Sate 側は「公開用 md を一時ファイルに書き出してコマンドに渡す」までを担い、
/// 書き出した md をどこへ届けるか（git push、rsync など）はコマンド側に任せる。
/// コマンドには環境変数で以下を渡す。
/// - `SATE_FILE`: 公開用 md の一時ファイルパス（実行後に削除される）
/// - `SATE_SLUG`: ファイル名から `.md` を除いたもの
/// - `SATE_TITLE`: タイトル（無ければ空文字）
/// - `SATE_IMAGES`: 記事で使っている画像を、位置情報を外して入れたフォルダ（実行後に削除される。画像が無ければ空文字）
///
/// GUI から起動したアプリは PATH が最小限なので、ログインシェル（`$SHELL -lc`）で実行して
/// git や Homebrew のコマンド、ssh-agent をユーザーのシェルと同じように使えるようにする。
#[tauri::command]
async fn run_publish_command(
    command: String,
    slug: String,
    title: String,
    content: String,
    vault: String,
    images: Vec<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = std::env::temp_dir().join("sate-publish");
        std::fs::create_dir_all(&dir).map_err(|e| format!("一時ディレクトリの作成に失敗: {e}"))?;
        let file = dir.join(format!("{slug}.md"));
        std::fs::write(&file, &content).map_err(|e| format!("一時ファイルの書き出しに失敗: {e}"))?;

        // 前回の画像が残っていると一緒に公開してしまうので、毎回作り直す
        let images_dir = dir.join(format!("{slug}-images"));
        let _ = std::fs::remove_dir_all(&images_dir);
        if !images.is_empty() {
            let prepared = std::fs::create_dir_all(&images_dir)
                .map_err(|e| format!("一時ディレクトリの作成に失敗: {e}"))
                .and_then(|()| prepare_images(&vault, &images, &images_dir));
            if let Err(e) = prepared {
                let _ = std::fs::remove_file(&file);
                let _ = std::fs::remove_dir_all(&images_dir);
                return Err(e);
            }
        }

        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
        let mut cmd = Command::new(&shell);
        cmd.arg("-lc")
            .arg(&command)
            .env("SATE_FILE", &file)
            .env("SATE_SLUG", &slug)
            .env("SATE_TITLE", &title)
            .env("SATE_IMAGES", if images.is_empty() { std::path::Path::new("") } else { &images_dir });
        if let Some(home) = std::env::var_os("HOME") {
            cmd.current_dir(home);
        }
        let result = cmd.output();
        let _ = std::fs::remove_file(&file);
        let _ = std::fs::remove_dir_all(&images_dir);

        let out = result.map_err(|e| format!("コマンドを実行できませんでした（{shell}）: {e}"))?;
        let log = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        )
        .trim()
        .to_string();
        if out.status.success() {
            Ok(log)
        } else {
            let code = out
                .status
                .code()
                .map_or("シグナルで終了".to_string(), |c| format!("終了コード {c}"));
            Err(if log.is_empty() { code } else { format!("{code}\n\n{log}") })
        }
    })
    .await
    .map_err(|e| format!("コマンド実行スレッドの異常終了: {e}"))?
}

#[cfg(target_os = "macos")]
fn prepare_images(vault: &str, images: &[String], dir: &std::path::Path) -> Result<(), String> {
    images::prepare_for_publish(std::path::Path::new(vault), images, dir)
}

#[cfg(not(target_os = "macos"))]
fn prepare_images(_vault: &str, _images: &[String], _dir: &std::path::Path) -> Result<(), String> {
    Err("画像つきの文章の公開は macOS だけで使えます".into())
}

/// ログイン時に起動したときに付ける引数（環境設定の「ログイン時に起動する」。tauri-plugin-autostart が登録する）
const LAUNCHED_AT_LOGIN_ARG: &str = "--launched-at-login";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![LAUNCHED_AT_LOGIN_ARG]),
        ))
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_sql::Builder::default().build());
    #[cfg(target_os = "macos")]
    let builder = builder
        .plugin(tauri_nspanel::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(biometric::BiometricState::default());
    builder
        .invoke_handler(tauri::generate_handler![
            run_publish_command,
            reveal_in_finder,
            #[cfg(target_os = "macos")]
            dive::hide_dive,
            #[cfg(target_os = "macos")]
            dive::set_hotkey,
            #[cfg(target_os = "macos")]
            dive::dive_attach,
            #[cfg(target_os = "macos")]
            dive::dive_ready,
            #[cfg(target_os = "macos")]
            dive::dive_exit_done,
            #[cfg(target_os = "macos")]
            dive::set_dive_blur,
            #[cfg(target_os = "macos")]
            biometric::biometric_available,
            #[cfg(target_os = "macos")]
            biometric::biometric_unlock,
            #[cfg(target_os = "macos")]
            biometric::biometric_cancel,
            #[cfg(target_os = "macos")]
            images::recent_images,
            #[cfg(target_os = "macos")]
            images::image_thumbnail,
            #[cfg(target_os = "macos")]
            images::import_image_file,
            #[cfg(target_os = "macos")]
            images::import_image_data
        ])
        .setup(|app| {
            // Sate の画面は隠れた状態で作られる。macOS では Dive として、起動・ホットキー・Dock・Cmd+Tab で出す（dive.rs）。
            // ログイン時に起動したときは出さずに待つ
            #[cfg(target_os = "macos")]
            dive::setup(app.handle(), !std::env::args().any(|arg| arg == LAUNCHED_AT_LOGIN_ARG))?;
            #[cfg(not(target_os = "macos"))]
            if let Some(window) = app.get_webview_window("main") {
                window.show()?;
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                // Dock のクリック（Sate がすでに前面のときも来る）
                dive::show(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
