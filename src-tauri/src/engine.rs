//! The built-in engine: a private ComfyUI (pinned release + its own Python and PyTorch) that the app
//! sets up on first run, so the studio works on a PC with no ComfyUI install. Every node the studio
//! sends is core ComfyUI except the DSLR EXIF save, which add_nodes writes in. Models come from a folder the user picks.

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// The ComfyUI release the studio's graphs are tested against (Krea 2 needs 0.37 or newer).
/// v0.45 added MiniMaxH3ImageConditioning (the H3 Image engine).
pub const COMFY_TAG: &str = "v0.46.3";
/// Port 8190, not 8188, so it never collides with a ComfyUI the user also runs.
pub const URL: &str = "http://127.0.0.1:8190";
/// Pinned: a "latest" link would change what every new install runs.
const UV_ZIP: &str = "https://github.com/astral-sh/uv/releases/download/0.12.15/uv-x86_64-pc-windows-msvc.zip";
const TORCH_INDEX: &str = "https://download.pytorch.org/whl/cu130";

/// Set up at the pinned release: an older engine counts as not installed, so the studio offers the update.
pub fn installed(dir: &Path) -> bool {
    fs::read_to_string(dir.join("installed.txt")).is_ok_and(|tag| tag.trim() == COMFY_TAG)
}

/// Output folder of the engine's ComfyUI (kept local: Pictures is often synced to OneDrive).
pub fn output_dir(dir: &Path) -> PathBuf {
    dir.join("output")
}

// shortcut: compiled in from the main install's node, so rebuild the app after changing that file
const DSLR_EXIF_NODE: &str = include_str!("../../../ComfyUI/custom_nodes/ComfyUI-DSLRExif/__init__.py");

/// Writes the studio's one custom node (Save Image (DSLR EXIF)) before each start, so older engines get it too.
pub fn add_nodes(dir: &Path) -> Result<(), String> {
    let node = dir.join("ComfyUI").join("custom_nodes").join("ComfyUI-DSLRExif");
    fs::create_dir_all(&node).and_then(|_| fs::write(node.join("__init__.py"), DSLR_EXIF_NODE)).map_err(|e| format!("Could not add the EXIF node: {e}"))
}

/// Flags the engine always runs with, after the user's own.
pub fn args(dir: &Path, models: &str) -> String {
    format!("--models-directory \"{models}\" --output-directory \"{}\"", output_dir(dir).display())
}

/// Runs one setup command, appending its output to the setup log.
fn run(log: &Path, what: &str, cmd: &mut Command) -> Result<(), String> {
    let mut f = fs::OpenOptions::new().create(true).append(true).open(log).map_err(|e| e.to_string())?;
    let _ = writeln!(f, "\n== {what}\n> {cmd:?}");
    let err = f.try_clone().map_err(|e| e.to_string())?;
    cmd.stdin(Stdio::null()).stdout(f).stderr(err);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    match cmd.status() {
        Ok(s) if s.success() => Ok(()),
        Ok(s) => Err(format!("{what} failed (exit code {})", s.code().unwrap_or(-1))),
        Err(e) => Err(format!("{what} failed: {e}")),
    }
}

/// curl and tar ship with Windows 10 and 11, so the app needs no HTTP/zip code of its own.
fn download(log: &Path, what: &str, url: &str, to: &Path) -> Result<(), String> {
    run(log, what, Command::new("curl.exe").args(["-L", "--fail", "--retry", "5", "--retry-all-errors", "-sS", "-o"]).arg(to).arg(url))
}

fn unzip(log: &Path, zip: &Path, into: &Path) -> Result<(), String> {
    fs::create_dir_all(into).map_err(|e| e.to_string())?;
    run(log, "Unpacking", Command::new("tar.exe").arg("-xf").arg(zip).arg("-C").arg(into))
}

/// Downloads and installs everything into `dir`. `step` reports progress for the studio.
/// Safe to rerun after a failure: each step redoes its own work.
pub fn install(dir: &Path, log: &Path, step: impl Fn(&str)) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let _ = fs::remove_file(dir.join("installed.txt"));
    let _ = fs::write(log, "");
    let uv = dir.join("uv").join("uv.exe");
    let uv_cmd = |args: &[&str]| {
        let mut c = Command::new(&uv);
        // keep Python and the package cache inside the engine folder (deleting it removes everything)
        // and out of the rest of Windows: no registry entry, no python.exe on PATH
        c.args(args)
            .env("UV_PYTHON_INSTALL_DIR", dir.join("python"))
            .env("UV_CACHE_DIR", dir.join("cache"))
            .env("UV_PYTHON_INSTALL_REGISTRY", "0")
            .env("UV_PYTHON_INSTALL_BIN", "0")
            .env("UV_HTTP_TIMEOUT", "300");
        c
    };

    step("Downloading the installer tool (uv)");
    download(log, "Download uv", UV_ZIP, &dir.join("uv.zip"))?;
    unzip(log, &dir.join("uv.zip"), &dir.join("uv"))?;

    step(&format!("Downloading ComfyUI {COMFY_TAG}"));
    let zip = dir.join("comfyui.zip");
    download(log, "Download ComfyUI", &format!("https://github.com/Comfy-Org/ComfyUI/archive/refs/tags/{COMFY_TAG}.zip"), &zip)?;
    let unpacked = dir.join(format!("ComfyUI-{}", COMFY_TAG.trim_start_matches('v')));
    let _ = fs::remove_dir_all(&unpacked);
    let _ = fs::remove_dir_all(dir.join("ComfyUI"));
    unzip(log, &zip, dir)?;
    fs::rename(&unpacked, dir.join("ComfyUI")).map_err(|e| format!("Could not set up the ComfyUI folder: {e}"))?;

    step("Installing Python 3.12");
    let venv = dir.join("venv");
    let _ = fs::remove_dir_all(&venv);
    run(log, "Create Python environment", uv_cmd(&["venv", "--python", "3.12", "--managed-python"]).arg(&venv))?;
    let python = venv.join("Scripts").join("python.exe");

    step("Installing PyTorch with CUDA (about 3 GB, the longest step)");
    // shortcut: CUDA 13.0 wheels need an NVIDIA driver from 580 on; offer cu128 if older GPUs/drivers must be supported
    // pinned to the pair the engine was tested with (Krea 2 Turbo 1024², RTX 3090: 8 s warm)
    run(log, "Install PyTorch", uv_cmd(&["pip", "install", "torch==2.14.1", "torchvision==0.29.1", "--index-url", TORCH_INDEX, "--python"]).arg(&python))?;

    step("Installing ComfyUI's packages");
    run(log, "Install ComfyUI requirements", uv_cmd(&["pip", "install", "-r"]).arg(dir.join("ComfyUI").join("requirements.txt")).arg("--python").arg(&python))?;

    let _ = fs::remove_file(dir.join("uv.zip"));
    let _ = fs::remove_file(&zip);
    fs::create_dir_all(output_dir(dir)).map_err(|e| e.to_string())?;
    fs::write(dir.join("installed.txt"), COMFY_TAG).map_err(|e| e.to_string())?;
    Ok(())
}
