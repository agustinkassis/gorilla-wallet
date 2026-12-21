fn main() {
    // declared, so only the pages in capabilities/ may call it
    let commands = tauri_build::AppManifest::new().commands(&["install_update"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands)).expect("failed to run tauri-build");
}
