//! The built-in engine: a private ComfyUI (pinned release + its own Python and PyTorch) that the app
//! sets up on first run, so the studio works on a PC with no ComfyUI install. Every node the studio
//! sends is core ComfyUI except the DSLR EXIF save, which add_nodes writes in. Models come from a folder the user picks;
//! an empty one gets the official Krea 2 starter set (download_models).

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

/// Krea 2 starter set for an empty models folder: the official Comfy-Org files, int8 builds
/// (they run on GPUs without FP8). (path inside the models folder, URL, size in bytes)
const STARTER: &[(&str, &str, u64)] = &[
    (
        "diffusion_models/krea2/krea2_turbo_int8_convrot.safetensors",
        "https://huggingface.co/Comfy-Org/Krea-2/resolve/main/diffusion_models/krea2_turbo_int8_convrot.safetensors",
        13_492_686_496,
    ),
    (
        "text_encoders/qwen3vl_4b_int8_convrot.safetensors",
        "https://huggingface.co/Comfy-Org/Krea-2/resolve/main/text_encoders/qwen3vl_4b_int8_convrot.safetensors",
        4_858_559_240,
    ),
    ("vae/qwen_image_vae.safetensors", "https://huggingface.co/Comfy-Org/Krea-2/resolve/main/vae/qwen_image_vae.safetensors", 253_806_246),
];
/// Subfolders ComfyUI expects, created so the user can drop in LoRAs and more models later.
const MODEL_DIRS: &[&str] = &["checkpoints", "diffusion_models", "loras", "text_encoders", "vae"];

fn part_of(file: &Path) -> PathBuf {
    file.with_extension("safetensors.part")
}

/// True when `dir` holds no files except (parts of) the starter set; Windows' own desktop.ini /
/// Thumbs.db don't count. Stops at the first other file, so a big models folder is cheap to check.
fn only_starter(models: &Path, dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else { return true };
    entries.flatten().all(|e| {
        let p = e.path();
        if p.is_dir() {
            return only_starter(models, &p);
        }
        let name = e.file_name().to_string_lossy().to_lowercase();
        name == "desktop.ini" || name == "thumbs.db" || STARTER.iter().any(|(rel, _, _)| p == models.join(rel) || p == part_of(&models.join(rel)))
    })
}

/// An empty models folder (or one with a starter download that didn't finish) gets the Krea 2
/// starter set; a folder with any other file is the user's own and is used as it is.
pub fn needs_models(models: &Path) -> bool {
    only_starter(models, models) && STARTER.iter().any(|(rel, _, size)| !fs::metadata(models.join(rel)).is_ok_and(|m| m.len() == *size))
}

/// Downloads the missing starter files into `models`, resuming a .part left by an earlier try.
pub fn download_models(models: &Path, log: &Path, step: impl Fn(&str)) -> Result<(), String> {
    for d in MODEL_DIRS {
        fs::create_dir_all(models.join(d)).map_err(|e| format!("Could not create {}: {e}", models.join(d).display()))?;
    }
    for (i, (rel, url, size)) in STARTER.iter().enumerate() {
        let to = models.join(rel);
        if fs::metadata(&to).is_ok_and(|m| m.len() == *size) {
            continue;
        }
        let name = rel.rsplit('/').next().unwrap_or(rel);
        step(&format!("Downloading Krea 2 models ({}/{}: {name}, {:.1} GB)", i + 1, STARTER.len(), *size as f64 / 1e9));
        fs::create_dir_all(to.parent().unwrap_or(models)).map_err(|e| e.to_string())?;
        let part = part_of(&to);
        // a complete .part (setup stopped before the rename) would make curl -C - fail on HTTP 416
        if !fs::metadata(&part).is_ok_and(|m| m.len() == *size) {
            run(log, &format!("Download {name}"), Command::new("curl.exe").args(["-L", "--fail", "--retry", "5", "--retry-all-errors", "-sS", "-C", "-", "-o"]).arg(&part).arg(url))?;
        }
        if !fs::metadata(&part).is_ok_and(|m| m.len() == *size) {
            let _ = fs::remove_file(&part);
            return Err(format!("{name} did not download completely. Press Download & set up again to retry."));
        }
        fs::rename(&part, &to).map_err(|e| format!("Could not save {name}: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_vs_own_models_folder() {
        let root = std::env::temp_dir().join(format!("studio-models-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("loras")).unwrap();
        fs::write(root.join("desktop.ini"), "").unwrap();
        assert!(needs_models(&root), "empty folder (empty subfolders, desktop.ini) gets the starter set");
        fs::create_dir_all(root.join("vae")).unwrap();
        fs::write(part_of(&root.join(STARTER[2].0)), "half").unwrap();
        assert!(needs_models(&root), "an unfinished starter download resumes");
        fs::write(root.join("loras").join("mine.safetensors"), "x").unwrap();
        assert!(!needs_models(&root), "any other file means it's the user's own folder");
        let _ = fs::remove_dir_all(&root);
    }
}
