use super::transfer::{Credentials, MAX_ENVELOPE};
use crate::{backup, error, provider, Paths};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use std::{fs::File, io::Read, ptr};
use tauri::{AppHandle, Manager};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB},
};
use zeroize::Zeroize;

const CONTEXT: &[u8] = b"NewWorld Windows credential migration v1";

#[derive(Deserialize)]
struct Envelope {
    version: u8,
    encrypted: String,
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
    if !provider::has_legacy_credentials(&paths) && !backup::has_legacy_password(app) {
        return;
    }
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
    let _ = saved.restore(app);
}
