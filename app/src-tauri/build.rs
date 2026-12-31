fn main() {
    // Names the page's one command, so capabilities/talk.json can allow it to the window's own page.
    let talk = tauri_build::AppManifest::new().commands(&["talk"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(talk)).expect("could not run tauri-build")
}
