use crate::{error, load_json, location, write_json, Paths};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    ffi::{CString, OsStr},
    fs, io,
    os::unix::{ffi::OsStrExt, fs::MetadataExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;

const WORKER: &str = "--apply-new-world-update";
const CONFIRM: &str = "--confirm-new-world-update";
const RESTORED: &str = "--new-world-update-restored";
const CANDIDATE: &str = "candidate.app";
const PARENT_TIMEOUT: Duration = Duration::from_secs(60);
const BOOT_TIMEOUT: Duration = Duration::from_secs(60);
const POLL: Duration = Duration::from_millis(125);
type Result<T> = std::result::Result<T, String>;

#[derive(Serialize, Deserialize)]
struct Plan {
    previous: String,
    version: String,
    parent: u32,
    requirement: String,
}

fn bundle() -> Result<(PathBuf, PathBuf)> {
    let executable = std::env::current_exe()
        .and_then(fs::canonicalize)
        .map_err(error)?;
    let app = executable
        .ancestors()
        .nth(3)
        .filter(|path| path.extension() == Some(OsStr::new("app")))
        .filter(|path| executable.starts_with(path.join("Contents/MacOS")))
        .ok_or("Install New World in a writable Applications folder before updating")?;
    Ok((app.to_owned(), executable))
}

fn directory(app: &Path, id: Uuid) -> Result<PathBuf> {
    Ok(app
        .parent()
        .ok_or("Invalid New World bundle")?
        .join(format!(".NewWorld-update-{id}")))
}

fn private_directory(path: &Path) -> Result<()> {
    let info = fs::symlink_metadata(path).map_err(error)?;
    // The installer and worker run as the same user. Refuse to follow a substituted directory.
    if !info.is_dir() || info.mode() & 0o077 != 0 || info.uid() != unsafe { libc::geteuid() } {
        return Err("Invalid New World update directory".into());
    }
    Ok(())
}

fn read_metadata(app: &Path, key: &str) -> Result<String> {
    let output = Command::new("/usr/bin/plutil")
        .args(["-extract", key, "raw", "-o", "-"])
        .arg(app.join("Contents/Info.plist"))
        .output()
        .map_err(error)?;
    if !output.status.success() {
        return Err("Missing application metadata".into());
    }
    Ok(String::from_utf8(output.stdout)
        .map_err(error)?
        .trim()
        .to_owned())
}

fn signing_details(app: &Path) -> Result<String> {
    let output = Command::new("/usr/bin/codesign")
        .args(["-d", "-r-", "--verbose=4"])
        .arg(app)
        .output()
        .map_err(error)?;
    if !output.status.success() {
        return Err("The installed application has no code signing requirement".into());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(format!("{stderr}\n{stdout}"))
}

fn signature_requirement(app: &Path, candidate: &Path) -> Result<String> {
    let installed = signing_details(app)?;
    if installed.lines().any(|line| line == "Signature=adhoc") {
        // Ad-hoc requirements bind a single build. Pin the CDHash from the
        // updater-verified archive for both staging and the swap worker.
        let details = signing_details(candidate)?;
        let hash = details
            .lines()
            .find_map(|line| line.strip_prefix("CDHash="))
            .filter(|hash| hash.len() == 40 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or("Missing update code directory hash")?;
        return Ok(format!(r#"cdhash H"{hash}""#));
    }
    installed
        .lines()
        .find_map(|line| line.strip_prefix("designated => "))
        .map(str::to_owned)
        .ok_or_else(|| "The installed application has no designated signing requirement".into())
}

fn valid_signature(candidate: &Path, requirement: &str) -> Result<bool> {
    // codesign treats -R as a file path unless the expression begins with '='.
    Ok(Command::new("/usr/bin/codesign")
        .args(["--verify", "--strict", "--deep", "-R"])
        .arg(format!("={requirement}"))
        .arg(candidate)
        .status()
        .map_err(error)?
        .success())
}

fn verify(app: &Path, candidate: &Path, executable: &OsStr, version: &str) -> Result<String> {
    if read_metadata(candidate, "CFBundleIdentifier")? != read_metadata(app, "CFBundleIdentifier")?
        || read_metadata(candidate, "CFBundleShortVersionString")? != version
        || executable != OsStr::new(&read_metadata(candidate, "CFBundleExecutable")?)
    {
        return Err("The application metadata does not match this update".into());
    }
    let architecture = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x86_64"
    };
    let architecture_matches = Command::new("/usr/bin/lipo")
        .args(["-verify_arch", architecture])
        .arg(candidate.join("Contents/MacOS").join(executable))
        .status()
        .map_err(error)?
        .success();
    if !architecture_matches {
        return Err("The update is for another Mac architecture".into());
    }
    let requirement = signature_requirement(app, candidate)?;
    if !valid_signature(candidate, &requirement)? {
        return Err("The update is not signed by the installed application’s publisher".into());
    }
    Ok(requirement)
}

fn candidate_from(package: &[u8], stage: &Path) -> Result<PathBuf> {
    tar::Archive::new(GzDecoder::new(package))
        .unpack(stage)
        .map_err(error)?;
    let mut entries = fs::read_dir(stage).map_err(error)?;
    let candidate = entries
        .next()
        .transpose()
        .map_err(error)?
        .ok_or("The update package is empty")?;
    if entries.next().is_some()
        || !candidate.file_type().map_err(error)?.is_dir()
        || candidate.path().extension() != Some(OsStr::new("app"))
    {
        return Err("Expected one application in the signed update package".into());
    }
    Ok(candidate.path())
}

pub fn prepare(version: &str, package: &[u8]) -> Result<()> {
    let (app, executable) = bundle()?;
    let id = Uuid::new_v4();
    let root = directory(&app, id)?;
    let scratch =
        tempfile::tempdir_in(app.parent().ok_or("Invalid application folder")?).map_err(error)?;
    let stage = scratch.path().join("package");
    fs::create_dir(&stage).map_err(error)?;
    let candidate = candidate_from(package, &stage)?;
    let executable_name = executable
        .file_name()
        .ok_or("Invalid New World executable")?;
    let requirement = verify(&app, &candidate, executable_name, version)?;
    fs::rename(candidate, scratch.path().join(CANDIDATE)).map_err(error)?;
    fs::remove_dir(stage).map_err(error)?;
    let plan = Plan {
        requirement,
        previous: read_metadata(&app, "CFBundleShortVersionString")?,
        version: version.into(),
        parent: std::process::id(),
    };
    write_json(
        &scratch.path().join("plan.json"),
        &serde_json::to_value(plan).map_err(error)?,
    )?;
    fs::rename(scratch.path(), &root).map_err(error)?;
    let mut child = match launch(&executable, &[WORKER, &id.to_string()]) {
        Ok(child) => child,
        Err(problem) => {
            let _ = fs::remove_dir_all(&root);
            return Err(problem);
        }
    };
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if load_json(&root.join("worker.json"))["pid"] == child.id() {
            return Ok(());
        }
        if child.try_wait().map_err(error)?.is_some() {
            break;
        }
        thread::sleep(POLL);
    }
    let _ = child.kill();
    let _ = child.wait();
    let _ = fs::remove_dir_all(root);
    Err("The New World update worker did not start".into())
}

fn launch(executable: &Path, args: &[&str]) -> Result<Child> {
    Command::new(executable)
        .args(args)
        .process_group(0)
        .stdin(Stdio::null())
        .spawn()
        .map_err(error)
}

fn swap(target: &Path, candidate: &Path) -> io::Result<()> {
    let target = CString::new(target.as_os_str().as_bytes())?;
    let candidate = CString::new(candidate.as_os_str().as_bytes())?;
    // Both paths are owned C strings on the same filesystem and live through the call.
    if unsafe { libc::renamex_np(target.as_ptr(), candidate.as_ptr(), libc::RENAME_SWAP) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

struct LibraryBackup {
    active: PathBuf,
    temporary: tempfile::TempDir,
}

impl LibraryBackup {
    fn create(active: PathBuf) -> Result<Self> {
        if !fs::symlink_metadata(&active).map_err(error)?.is_dir() {
            return Err("The current library storage is missing".into());
        }
        let parent = active.parent().ok_or("Invalid library storage directory")?;
        let temporary = tempfile::Builder::new()
            .prefix(".new-world-before-update-")
            .tempdir_in(parent)
            .map_err(error)?;
        let saved = temporary.path().join(location::WEB_DATA);
        let source = CString::new(active.as_os_str().as_bytes()).map_err(error)?;
        let target = CString::new(saved.as_os_str().as_bytes()).map_err(error)?;
        // Clone the directory on APFS. Both owned C strings live through the call.
        if unsafe { libc::clonefile(source.as_ptr(), target.as_ptr(), 0) } != 0 {
            if saved.exists() {
                fs::remove_dir_all(&saved).map_err(error)?;
            }
            location::copy_tree(&active, &saved).map_err(error)?;
        }
        Ok(Self { active, temporary })
    }

    fn restore(self) -> Result<()> {
        let saved = self.temporary.path().join(location::WEB_DATA);
        let restored = match fs::symlink_metadata(&self.active) {
            Ok(_) => swap(&self.active, &saved),
            Err(problem) if problem.kind() == io::ErrorKind::NotFound => {
                fs::rename(&saved, &self.active)
            }
            Err(problem) => Err(problem),
        };
        if let Err(problem) = restored {
            let kept = self.temporary.keep();
            return Err(format!(
                "Could not restore the previous library. Backup at {}: {problem}",
                kept.display()
            ));
        }
        Ok(())
    }
}

fn wait_for_exit(pid: u32) -> Result<()> {
    let pid = i32::try_from(pid)
        .ok()
        .filter(|pid| *pid > 1)
        .ok_or("Invalid parent process")?;
    let deadline = Instant::now() + PARENT_TIMEOUT;
    loop {
        // Signal 0 only checks whether the parent still exists.
        if unsafe { libc::kill(pid, 0) } != 0
            && io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
        {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err("New World did not exit for the update".into());
        }
        thread::sleep(POLL);
    }
}

fn wait_for_boot(child: &mut Child, root: &Path, version: &str) -> Result<()> {
    let deadline = Instant::now() + BOOT_TIMEOUT;
    while Instant::now() < deadline && child.try_wait().map_err(error)?.is_none() {
        let receipt = load_json(&root.join("boot.json"));
        if receipt["pid"] == child.id() && receipt["version"] == version {
            return Ok(());
        }
        thread::sleep(POLL);
    }
    Err("The new version did not open its library".into())
}

fn apply(id: Uuid) -> Result<()> {
    let (app, executable) = bundle()?;
    let root = directory(&app, id)?;
    private_directory(&root)?;
    let plan: Plan = serde_json::from_value(load_json(&root.join("plan.json"))).map_err(error)?;
    if plan.parent != unsafe { libc::getppid() } as u32
        || plan.previous != read_metadata(&app, "CFBundleShortVersionString")?
        || match (
            super::stable_version(&plan.version),
            super::stable_version(&plan.previous),
        ) {
            (Some(next), Some(previous)) => next <= previous,
            _ => true,
        }
    {
        return Err("Invalid New World update plan".into());
    }
    let stage = root.join(CANDIDATE);
    if !fs::symlink_metadata(&stage).map_err(error)?.is_dir() {
        return Err("Invalid staged application".into());
    }
    let requirement = verify(
        &app,
        &stage,
        executable
            .file_name()
            .ok_or("Invalid New World executable")?,
        &plan.version,
    )?;
    if requirement != plan.requirement {
        return Err("The staged update signature changed".into());
    }
    write_json(
        &root.join("worker.json"),
        &json!({ "pid": std::process::id() }),
    )?;
    let mut parent_exited = false;
    let mut exchanged = false;
    let mut library = None;
    let result = (|| {
        wait_for_exit(plan.parent)?;
        parent_exited = true;
        {
            let paths = Paths::new().map_err(error)?;
            if !paths.ready() {
                return Err("The library was not ready for the update".into());
            }
            library = Some(LibraryBackup::create(
                paths.native.join(location::WEB_DATA),
            )?);
        }
        swap(&app, &stage).map_err(error)?;
        exchanged = true;
        let mut child = launch(&executable, &[CONFIRM, &id.to_string()])?;
        if let Err(problem) = wait_for_boot(&mut child, &root, &plan.version) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(problem);
        }
        Ok(())
    })();
    if let Err(problem) = result {
        if exchanged {
            if let Err(swap_error) = swap(&app, &stage) {
                if let Some(backup) = library.take() {
                    let kept = backup.temporary.keep();
                    eprintln!("New World previous library: {}", kept.display());
                }
                return Err(format!(
                    "{problem}; previous bundle retained at {}: {swap_error}",
                    stage.display()
                ));
            }
            if let Some(backup) = library.take() {
                backup.restore()?;
            }
        }
        if parent_exited {
            launch(&executable, &[RESTORED])?;
        }
        let _ = fs::remove_dir_all(&root);
        return Err(problem);
    }
    fs::remove_dir_all(root).map_err(error)
}

pub fn worker() -> Option<Result<()>> {
    let mut args = std::env::args().skip(1);
    (args.next().as_deref() == Some(WORKER)).then(|| {
        let token = args.next().ok_or("Missing New World update token")?;
        apply(Uuid::parse_str(&token).map_err(error)?)
    })
}

pub fn confirm_ready() -> Result<()> {
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() != Some(CONFIRM) {
        return Err("No pending New World update".into());
    }
    let id = args
        .next()
        .and_then(|token| Uuid::parse_str(&token).ok())
        .ok_or("Invalid New World update token")?;
    let (app, _) = bundle()?;
    let root = directory(&app, id)?;
    private_directory(&root)?;
    let version = read_metadata(&app, "CFBundleShortVersionString")?;
    if load_json(&root.join("plan.json"))["version"] != version {
        return Err("The running application does not match the update".into());
    }
    write_json(
        &root.join("boot.json"),
        &json!({ "pid": std::process::id(), "version": version }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ad_hoc_updates_pin_the_new_build_instead_of_the_installed_hash() {
        let dir = tempfile::tempdir().unwrap();
        let sign = |name: &str| {
            let path = dir.path().join(name);
            fs::copy(std::env::current_exe().unwrap(), &path).unwrap();
            assert!(Command::new("/usr/bin/codesign")
                .args(["--force", "--sign", "-", "--identifier", name])
                .arg(&path)
                .status()
                .unwrap()
                .success());
            path
        };
        let old = sign("old");
        let new = sign("new");
        let requirement = signature_requirement(&old, &new).unwrap();
        for path in [&new, &old] {
            let valid = valid_signature(path, &requirement).unwrap();
            assert_eq!(valid, path == &new);
        }
    }

    #[test]
    fn swaps_the_bundle_and_restores_it_if_startup_fails() {
        let root = tempfile::tempdir().unwrap();
        let app = root.path().join("New World.app");
        let stage = root.path().join(CANDIDATE);
        fs::create_dir(&app).unwrap();
        fs::create_dir(&stage).unwrap();
        fs::write(app.join("version"), "0.33.0").unwrap();
        fs::write(stage.join("version"), "0.33.1").unwrap();
        swap(&app, &stage).unwrap();
        assert_eq!(fs::read_to_string(app.join("version")).unwrap(), "0.33.1");
        let mut failed = launch(Path::new("/usr/bin/false"), &[]).unwrap();
        assert!(wait_for_boot(&mut failed, root.path(), "0.33.1").is_err());
        swap(&app, &stage).unwrap();
        assert_eq!(fs::read_to_string(app.join("version")).unwrap(), "0.33.0");
        assert_eq!(fs::read_to_string(stage.join("version")).unwrap(), "0.33.1");
    }

    #[test]
    fn restores_the_library_as_it_was_before_the_new_version_opened_it() {
        let root = tempfile::tempdir().unwrap();
        let library = root.path().join(location::WEB_DATA);
        fs::create_dir(&library).unwrap();
        fs::write(library.join("manuscript"), "before the update").unwrap();
        let backup = LibraryBackup::create(library.clone()).unwrap();
        fs::write(
            library.join("manuscript"),
            "unfinished change by the new app",
        )
        .unwrap();
        backup.restore().unwrap();
        assert_eq!(
            fs::read_to_string(library.join("manuscript")).unwrap(),
            "before the update"
        );
    }
}
