use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{window::Color, AppHandle, Manager, Theme};

struct Appearance {
    revealed: AtomicBool,
    mica: bool,
    persisted_scheme: Mutex<Option<String>>,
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

fn read_persisted_scheme(app: &AppHandle) -> Option<String> {
    app.path()
        .app_local_data_dir()
        .ok()
        .and_then(|d| std::fs::read_to_string(d.join("appearance.txt")).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| s == "light" || s == "dark")
}

pub fn saved_scheme(app: &AppHandle) -> String {
    if let Some(state) = app.try_state::<Appearance>() {
        if let Ok(guard) = state.persisted_scheme.lock() {
            if let Some(saved) = guard.as_ref() {
                return saved.clone();
            }
        }
    }
    read_persisted_scheme(app).unwrap_or_else(|| "dark".into())
}

pub fn theme_and_bg(scheme: &str) -> (Theme, Color) {
    if scheme == "light" {
        (Theme::Light, Color(244, 246, 249, 255))
    } else {
        (Theme::Dark, Color(15, 15, 17, 255))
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

/// Applies Windows 11 native rounded corners and optional Mica backdrop to the borderless `"mini"` window,
/// falling back silently on older Windows builds.
pub fn style_mini_window(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
            DWM_WINDOW_CORNER_PREFERENCE,
        };
        if let Ok(hwnd) = window.hwnd() {
            let pref: DWM_WINDOW_CORNER_PREFERENCE = DWMWCP_ROUND;
            unsafe {
                let _ = DwmSetWindowAttribute(
                    HWND(hwnd.0),
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    (&raw const pref).cast(),
                    std::mem::size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
                );
            }
        }
        if window_vibrancy::apply_mica(window, None).is_ok() {
            let _ = window.eval("document.documentElement.classList.add('mica')");
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window;
    }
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

    let persisted = read_persisted_scheme(app);
    let scheme = persisted.clone().unwrap_or_else(|| "dark".into());
    app.manage(Appearance {
        revealed: AtomicBool::new(false),
        mica,
        persisted_scheme: Mutex::new(persisted),
    });
    let _ = apply(app, &scheme);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(4)).await;
        let _ = reveal_at_startup(&app);
    });
}

#[tauri::command]
pub async fn apply_window_appearance(app: AppHandle, scheme: String) -> Result<(), String> {
    if scheme != "dark" && scheme != "light" {
        return Err("Неизвестная тема.".into());
    }
    apply(&app, &scheme)?;
    if app.state::<Appearance>().mica {
        if let Some(window) = app.get_webview_window("main") {
            // The page has mounted when it requests its initial appearance.
            let _ = window.eval("document.documentElement.classList.add('mica')");
        }
        if let Some(mini) = app.get_webview_window("mini") {
            let _ = mini.eval("document.documentElement.classList.add('mica')");
        }
    }
    reveal_at_startup(&app)?;

    let already_saved = app
        .state::<Appearance>()
        .persisted_scheme
        .lock()
        .is_ok_and(|guard| guard.as_deref() == Some(scheme.as_str()));
    if already_saved {
        return Ok(());
    }

    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Каталог настроек недоступен.")?;
    let scheme_to_write = scheme.clone();
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::write(dir.join("appearance.txt"), scheme_to_write)
            .map_err(|_| "Не удалось сохранить тему.".to_string())
    })
    .await
    .map_err(|_| "Не удалось сохранить тему.".to_string())??;

    if let Ok(mut guard) = app.state::<Appearance>().persisted_scheme.lock() {
        *guard = Some(scheme);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_and_bg_matches_youtube_dark_and_light_palette() {
        let (dark_theme, dark_bg) = theme_and_bg("dark");
        assert!(matches!(dark_theme, Theme::Dark));
        assert_eq!(dark_bg, Color(15, 15, 17, 255));

        let (light_theme, light_bg) = theme_and_bg("light");
        assert!(matches!(light_theme, Theme::Light));
        assert_eq!(light_bg, Color(244, 246, 249, 255));
    }
}
