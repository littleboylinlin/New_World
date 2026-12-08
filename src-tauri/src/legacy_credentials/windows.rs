use crate::{backup, error, provider, Paths};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{fs::File, io::Read, ptr};
use tauri::{AppHandle, Manager};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB},
};
use zeroize::Zeroize;

const CONTEXT: &[u8] = b"NewWorld Windows credential migration v1";
const MAX_ENVELOPE: u64 = 1024 * 1024;

#[derive(Deserialize)]
struct Envelope {
    version: u8,
    encrypted: String,
}

#[derive(Deserialize)]
struct Credentials {
    models: Vec<Credential>,
    backup: Option<Credential>,
}

#[derive(Deserialize)]
struct Credential {
    fingerprint: String,
    secret: String,
}

impl Credential {
    fn for_reference(&self, reference: &str) -> Option<&str> {
        let digest = format!("{:x}", Sha256::digest(reference.as_bytes()));
        (self.fingerprint == digest && !self.secret.is_empty()).then_some(self.secret.as_str())
    }
}

impl Drop for Credential {
    fn drop(&mut self) {
        self.secret.zeroize();
    }
}

fn blob(bytes: &mut [u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_mut_ptr(),
    }
}

fn decrypt(encrypted: &mut [u8]) -> Result<Credentials, String> {
    let mut context = CONTEXT.to_vec();
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &blob(encrypted),
            ptr::null_mut(),
            &blob(&mut context),
            ptr::null(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 {
        return Err(error(std::io::Error::last_os_error()));
    }
    if output.pbData.is_null() {
        return Err("Windows returned no credential data".into());
    }
    let result = unsafe {
        let bytes = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let result = serde_json::from_slice(bytes).map_err(error);
        bytes.zeroize();
        LocalFree(output.pbData.cast());
        result
    };
    result
}

pub fn recover(app: &AppHandle) {
    let paths = app.state::<Paths>();
    let file = paths
        .profile
        .join("NewWorld-migration")
        .join("windows-credentials.json");
    let Ok(file) = File::open(file) else { return };
    let Ok(envelope) = serde_json::from_reader::<_, Envelope>(file.take(MAX_ENVELOPE)) else {
        return;
    };
    if envelope.version != 1 {
        return;
    }
    let Ok(mut encrypted) = STANDARD.decode(envelope.encrypted) else {
        return;
    };
    let Ok(saved) = decrypt(&mut encrypted) else {
        return;
    };
    if let Some(password) = saved.backup.as_ref() {
        let _ = backup::recover_credentials(app, |reference| password.for_reference(reference));
    }
    let _ = provider::recover_credentials(app, |reference| {
        saved
            .models
            .iter()
            .find_map(|model| model.for_reference(reference))
    });
}
