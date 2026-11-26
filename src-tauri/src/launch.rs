//! Starting ComfyUI from a folder the user picked: find its main.py and Python, read the flags its
//! own .bat launchers use, run it hidden with output in a log file, and stop it when the app quits.

use std::{
    fs,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub struct Install {
    pub python: PathBuf,
    pub main_py: PathBuf,
    /// where the portable .bat files run from (the folder holding python_embeded), else the ComfyUI folder
    pub workdir: PathBuf,
}

/// Accepts the portable / Easy-Install root (python_embeded + ComfyUI) or the ComfyUI folder itself
/// (with python_embeded beside it, or a venv / .venv inside or beside it).
pub fn find_install(folder: &Path) -> Result<Install, String> {
    let comfy = [folder.to_path_buf(), folder.join("ComfyUI")]
        .into_iter()
        .find(|d| d.join("main.py").is_file())
        .ok_or_else(|| format!("No ComfyUI here: {} has no main.py (pick the ComfyUI folder or the folder that contains it)", folder.display()))?;
    let parent = comfy.parent().unwrap_or(&comfy).to_path_buf();
    let candidates = [
        parent.join("python_embeded"),
        comfy.join("venv").join("Scripts"),
        comfy.join(".venv").join("Scripts"),
        parent.join("venv").join("Scripts"),
        parent.join(".venv").join("Scripts"),
    ];
    let python = candidates
        .iter()
        .map(|d| d.join("python.exe"))
        .find(|p| p.is_file())
        .ok_or_else(|| format!("Found ComfyUI in {}, but no Python next to it (python_embeded, venv or .venv)", comfy.display()))?;
    let workdir = if python.parent().is_some_and(|d| d.ends_with("python_embeded")) { parent } else { comfy.clone() };
    Ok(Install { python, main_py: comfy.join("main.py"), workdir })
}

/// The .bat files around the install that start main.py, with the flags they pass, so the user can
/// keep the flags they already launch with (attention backend, --fast, ...).
pub fn launchers(folder: &Path, install: &Install) -> Vec<(String, String)> {
    let mut dirs = vec![folder.to_path_buf(), install.workdir.clone()];
    if let Some(p) = install.main_py.parent().and_then(Path::parent) {
        dirs.push(p.to_path_buf());
    }
    dirs.sort();
    dirs.dedup();
    let mut found = Vec::new();
    for dir in dirs {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            let path = e.path();
            if !path.extension().is_some_and(|x| x.eq_ignore_ascii_case("bat")) {
                continue;
            }
            let Ok(text) = fs::read_to_string(&path) else { continue };
            if let Some(args) = text.lines().find_map(main_py_args) {
                found.push((path.file_stem().unwrap_or_default().to_string_lossy().into_owned(), args));
            }
        }
    }
    found.sort();
    found
}

/// `.\python_embeded\python.exe -I ComfyUI\main.py --fast --listen` -> `--fast --listen`
fn main_py_args(line: &str) -> Option<String> {
    let line = line.trim();
    if line.starts_with("::") || line.to_ascii_lowercase().starts_with("rem ") {
        return None;
    }
    let at = line.find("main.py")?;
    // stop at batch plumbing such as `%*`, `&& pause` or a redirect
    let rest = line[at + "main.py".len()..].split(['&', '|', '>']).next().unwrap_or("");
    Some(rest.replace("%*", "").trim_start_matches('"').trim().to_string())
}

/// Whitespace split that keeps "quoted values" together.
pub fn split_args(s: &str) -> Vec<String> {
    let (mut out, mut cur, mut quoted) = (Vec::new(), String::new(), false);
    for c in s.chars() {
        match c {
            '"' => quoted = !quoted,
            c if c.is_whitespace() && !quoted => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// Starts main.py hidden. Our --port and --disable-auto-launch come last so they win over the user's
/// flags (--windows-standalone-build would otherwise open a browser tab).
pub fn start(install: &Install, args: &str, port: u16, log: &Path) -> Result<Child, String> {
    let out = fs::File::create(log).map_err(|e| format!("Could not create {}: {e}", log.display()))?;
    let err = out.try_clone().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(&install.python);
    cmd.arg("-s")
        .arg(&install.main_py)
        .args(split_args(args))
        .args(["--port", &port.to_string(), "--disable-auto-launch"])
        .current_dir(&install.workdir)
        // ComfyUI prints non-ASCII; without these a redirected stdout uses the ANSI code page and crashes
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .stdin(Stdio::null())
        .stdout(out)
        .stderr(err);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.spawn().map_err(|e| format!("Could not start {}: {e}", install.python.display()))
}

/// Ends ComfyUI and anything it spawned.
pub fn stop(child: &mut Child) {
    // an exited process's ID may already belong to another program, so never taskkill it
    if !matches!(child.try_wait(), Ok(None)) {
        return;
    }
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill").args(["/PID", &child.id().to_string(), "/T", "/F"]).creation_flags(CREATE_NO_WINDOW).status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Last lines of the log, shown in the studio when ComfyUI exits on its own.
pub fn log_tail(log: &Path, lines: usize) -> String {
    let text = fs::read(log).map(|b| strip_ansi(&String::from_utf8_lossy(&b))).unwrap_or_default();
    let all: Vec<&str> = text.lines().collect();
    all[all.len().saturating_sub(lines)..].join("\n")
}

/// ComfyUI colours its log lines (`\x1b[32m[INFO]\x1b[0m`); the studio shows plain text.
fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            // skip "[" + parameters up to the final letter
            for c in chars.by_ref() {
                if c.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_flags_from_bat_lines() {
        assert_eq!(main_py_args(r".\python_embeded\python.exe -I -W ignore::FutureWarning ComfyUI\main.py --use-ck-attention --fast fp16_accumulation --listen").as_deref(), Some("--use-ck-attention --fast fp16_accumulation --listen"));
        assert_eq!(main_py_args(r"python main.py --lowvram %* && pause").as_deref(), Some("--lowvram"));
        assert_eq!(main_py_args(r#""%~dp0python\python.exe" "%~dp0ComfyUI\main.py" --cpu"#).as_deref(), Some("--cpu"));
        assert_eq!(main_py_args("rem python main.py --old"), None);
        assert_eq!(main_py_args("echo hi"), None);
    }

    #[test]
    fn splits_args_with_quotes() {
        assert_eq!(split_args(r#"--fast fp16_accumulation  --output-directory "D:\my out""#), ["--fast", "fp16_accumulation", "--output-directory", r"D:\my out"]);
        assert!(split_args("   ").is_empty());
    }

    #[test]
    fn strips_log_colours() {
        assert_eq!(strip_ansi("\x1b[32m[INFO]\x1b[0m pytorch 2.11"), "[INFO] pytorch 2.11");
    }
}
