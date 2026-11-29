use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{window::Color, AppHandle, Manager, Theme};

struct Appearance {
    revealed: AtomicBool,
    mica: bool,
}

pub fn mark_main_revealed(app: &AppHandle) {
    app.state::<Appearance>()
        .revealed
        .store(true, Ordering::Relaxed);
}

fn reveal_at_startup(app: &AppHandle) -> Result<(), String> {
    if !app
        .state::<Appearance>()
        .revealed
        .swap(true, Ordering::Relaxed)
    {
        if let Some(window) = app.get_webview_window("main") {
            window.show().map_err(|_| "Не удалось открыть окно.")?;
            crate::tray::report_window_visibility(app, true);
        }
    }
    Ok(())
}

pub fn saved_scheme(app: &AppHandle) -> String {
    app.path()
        .app_local_data_dir()
        .ok()
        .and_then(|d| std::fs::read_to_string(d.join("appearance.txt")).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| s == "light" || s == "dark")
        .unwrap_or_else(|| "dark".into())
}

pub fn theme_and_bg(scheme: &str) -> (Theme, Color) {
    if scheme == "light" {
        (Theme::Light, Color(243, 246, 251, 255))
    } else {
        (Theme::Dark, Color(24, 24, 24, 255))
    }
}

pub fn apply_to_window(window: &tauri::WebviewWindow, scheme: &str) -> Result<(), String> {
    let (theme, bg) = theme_and_bg(scheme);
    window
        .set_theme(Some(theme))
        .map_err(|_| "Не удалось применить оформление окна.")?;
    window
        .set_background_color(Some(bg))
        .map_err(|_| "Не удалось применить фон окна.")?;
    Ok(())
}

fn apply(app: &AppHandle, scheme: &str) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        apply_to_window(&window, scheme)?;
    }
    if let Some(mini) = app.get_webview_window("mini") {
        let _ = apply_to_window(&mini, scheme);
    }
    Ok(())
}
pub fn setup(app: &AppHandle) {
    #[cfg(windows)]
    let mica = app
        .get_webview_window("main")
        .is_some_and(|window| window_vibrancy::apply_mica(&window, None).is_ok());
    #[cfg(not(windows))]
    let mica = false;

    app.manage(Appearance {
        revealed: AtomicBool::new(false),
        mica,
    });
    let scheme = saved_scheme(app);
    let _ = apply(app, &scheme);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(4)).await;
        let _ = reveal_at_startup(&app);
    });
}
#[tauri::command]
pub fn apply_window_appearance(app: AppHandle, scheme: String) -> Result<(), String> {
    if scheme != "dark" && scheme != "light" {
        return Err("Неизвестная тема.".into());
    }
    apply(&app, &scheme)?;
    if app.state::<Appearance>().mica {
        if let Some(window) = app.get_webview_window("main") {
            // The page has mounted when it requests its initial appearance.
            let _ = window.eval("document.documentElement.classList.add('mica')");
        }
    }
    reveal_at_startup(&app)?;
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Каталог настроек недоступен.")?;
    std::fs::write(dir.join("appearance.txt"), scheme).map_err(|_| "Не удалось сохранить тему.")?;
    Ok(())
}
