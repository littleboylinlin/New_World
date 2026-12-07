use crate::error;
use flate2::read::GzDecoder;
use std::{
    fs::{self, File},
    io::{self, ErrorKind},
    path::Path,
    process::{Command, Stdio},
};

/// Chromium uses region locks for LevelDB. Hold the locks while copying both stores.
fn lock_leveldb(path: &Path) -> Result<File, String> {
    let file = File::options()
        .read(true)
        .write(true)
        .open(path)
        .map_err(|problem| {
            if problem.kind() == ErrorKind::PermissionDenied
                || problem.kind() == ErrorKind::WouldBlock
            {
                "legacy-in-use".to_owned()
            } else {
                error(problem)
            }
        })?;
    lock_file(&file).map_err(|problem| {
        if problem.kind() == ErrorKind::PermissionDenied
            || problem.kind() == ErrorKind::WouldBlock
            || (cfg!(windows) && matches!(problem.raw_os_error(), Some(32 | 33)))
        {
            "legacy-in-use".to_owned()
        } else {
            error(problem)
        }
    })?;
    Ok(file)
}

#[cfg(unix)]
fn lock_file(file: &File) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    let mut lock: libc::flock = unsafe { std::mem::zeroed() };
    lock.l_type = libc::F_WRLCK as _;
    lock.l_whence = libc::SEEK_SET as _;
    // SAFETY: the file owns the descriptor and lock is initialized for a whole-file write lock.
    if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_SETLK, &lock) } == -1 {
        return Err(io::Error::last_os_error());
    }
    fs2::FileExt::try_lock_exclusive(file)
}

#[cfg(windows)]
fn lock_file(file: &File) -> io::Result<()> {
    fs2::FileExt::try_lock_exclusive(file).map_err(|problem| {
        if problem.raw_os_error() == Some(33) {
            io::Error::new(ErrorKind::WouldBlock, problem)
        } else {
            problem
        }
    })
}

fn lock_tree(path: &Path, locks: &mut Vec<File>) -> Result<(), String> {
    for child in fs::read_dir(path).map_err(error)? {
        let child = child.map_err(error)?;
        let kind = child.file_type().map_err(error)?;
        if kind.is_dir() {
            lock_tree(&child.path(), locks)?;
        } else if kind.is_file() && child.file_name() == "LOCK" {
            locks.push(lock_leveldb(&child.path())?);
        } else if !kind.is_file() {
            return Err("Invalid Chromium storage entry".into());
        }
    }
    Ok(())
}

fn copy_tree(source: &Path, target: &Path) -> Result<(), String> {
    fs::create_dir(target).map_err(error)?;
    for child in fs::read_dir(source).map_err(error)? {
        let child = child.map_err(error)?;
        let kind = child.file_type().map_err(error)?;
        let target = target.join(child.file_name());
        if kind.is_dir() {
            copy_tree(&child.path(), &target)?;
        } else if kind.is_file() {
            // The reader creates its own LOCK files. Opening a locked source file again on Unix
            // could also release a process-wide fcntl lock when that second handle closes.
            if child.file_name() != "LOCK" {
                fs::copy(child.path(), target).map_err(error)?;
            }
        } else {
            return Err("Invalid Chromium storage entry".into());
        }
    }
    Ok(())
}

fn snapshot(source: &Path, copy: &Path) -> Result<(), String> {
    let mut locks = Vec::new();
    let mut stores = Vec::new();
    for name in ["IndexedDB", "Local Storage"] {
        let path = source.join(name);
        match fs::symlink_metadata(&path) {
            Ok(info) if info.is_dir() => {
                lock_tree(&path, &mut locks)?;
                stores.push((path, copy.join(name)));
            }
            Ok(_) => return Err("Invalid Chromium data directory".into()),
            Err(problem) if problem.kind() == ErrorKind::NotFound => {}
            Err(problem) => return Err(error(problem)),
        }
    }
    for (source, target) in stores {
        copy_tree(&source, &target)?;
    }
    Ok(())
}

pub fn stage(archive: &Path, source: &Path, destination: &Path) -> Result<(), String> {
    let archive = File::open(archive).map_err(|problem| {
        if problem.kind() == ErrorKind::NotFound {
            "legacy-reader-unavailable".to_owned()
        } else {
            error(problem)
        }
    })?;
    let work = tempfile::tempdir().map_err(error)?;
    let copy = work.path().join("profile");
    fs::create_dir(&copy).map_err(error)?;
    snapshot(source, &copy)?;
    let runtime = work.path().join("reader");
    tar::Archive::new(GzDecoder::new(archive))
        .unpack(&runtime)
        .map_err(error)?;
    let staging = tempfile::Builder::new()
        .prefix(".new-world-tauri-import-")
        .tempdir_in(
            destination
                .parent()
                .ok_or("Invalid migration destination")?,
        )
        .map_err(error)?;
    let binary = if cfg!(target_os = "macos") {
        runtime.join("Electron.app/Contents/MacOS/Electron")
    } else if cfg!(target_os = "windows") {
        runtime.join("electron.exe")
    } else {
        runtime.join("electron")
    };
    let mut copy_arg = std::ffi::OsString::from("--nw-copy=");
    copy_arg.push(&copy);
    let mut stage_arg = std::ffi::OsString::from("--nw-stage=");
    stage_arg.push(staging.path());
    let mut command = Command::new(binary);
    command
        .arg(runtime.join("bundled.cjs"))
        .arg(copy_arg)
        .arg(stage_arg)
        .current_dir(&runtime)
        .env_remove("ELECTRON_RUN_AS_NODE")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    if !command.status().map_err(error)?.success()
        || !staging.path().join("manifest.json").is_file()
    {
        return Err("legacy-reader-failed".into());
    }
    fs::rename(staging.path(), destination).map_err(error)
}
