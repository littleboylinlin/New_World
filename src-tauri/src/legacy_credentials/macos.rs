use super::transfer::{Credentials, MAX_ENVELOPE};
use crate::{backup, error, provider, Paths};
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use security_framework::os::macos::keychain::{SecKeychain, SecPreferencesDomain};
use serde::Deserialize;
use std::{fs::File, io::Read};
use tauri::{AppHandle, Manager};
use uuid::Uuid;
use zeroize::Zeroizing;

const SERVICE: &str = "com.littleboylinlin.newworld.migration";
const CONTEXT: &str = "NewWorld macOS credential migration v1";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Envelope {
    version: u8,
    key_id: Uuid,
    iv: String,
    encrypted: String,
}

impl Envelope {
    fn decrypt(self, account_key: &[u8]) -> Result<Credentials, String> {
        let iv = STANDARD.decode(self.iv).map_err(error)?;
        let nonce = Nonce::try_assume_unique_for_key(&iv).map_err(error)?;
        let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, account_key).map_err(error)?);
        let mut encrypted = Zeroizing::new(STANDARD.decode(self.encrypted).map_err(error)?);
        let context = format!("{CONTEXT}:{}", self.key_id);
        let clear = key
            .open_in_place(nonce, Aad::from(context.as_bytes()), &mut encrypted)
            .map_err(error)?;
        serde_json::from_slice(clear).map_err(error)
    }
}

pub fn recover(app: &AppHandle) {
    let paths = app.state::<Paths>();
    if !provider::has_legacy_credentials(&paths) && !backup::has_legacy_password(app) {
        return;
    }
    let path = paths
        .profile
        .join("NewWorld-migration/macos-credentials.json");
    let Ok(file) = File::open(path) else { return };
    let Ok(envelope) = serde_json::from_reader::<_, Envelope>(file.take(MAX_ENVELOPE)) else {
        return;
    };
    if envelope.version != 1 {
        return;
    }
    let Ok(keychain) = SecKeychain::default_for_domain(SecPreferencesDomain::User) else {
        return;
    };
    #[cfg(all(debug_assertions, feature = "native-smoke"))]
    if let Err(problem) =
        crate::native_smoke::seed_transfer_key(&paths, &keychain, SERVICE, envelope.key_id)
    {
        eprintln!("New World Keychain fixture: {problem}");
        return;
    }
    let Ok((key, item)) = keychain.find_generic_password(SERVICE, &envelope.key_id.to_string())
    else {
        return;
    };
    if let Ok(credentials) = envelope.decrypt(key.as_ref()) {
        if credentials.restore(app).is_ok()
            && !provider::has_legacy_credentials(&paths)
            && !backup::has_legacy_password(app)
        {
            item.delete();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verifies_node_envelope_and_binds_it_to_keychain_account() {
        let fixture = || Envelope {
            version: 1,
            key_id: "cc3d0660-c994-460a-96a0-ba73d229be95".parse().unwrap(),
            iv: STANDARD.encode([2; 12]),
            // Node AES-256-GCM output for {"models":[],"backup":null} and this account.
            encrypted: "fPSkJi4yrY7x9ueVcIWg08HepJ/Ji+MEseudbnV9aSrLuJTdfwYf3I08sA==".into(),
        };
        assert!(fixture().decrypt(&[1; 32]).is_ok());
        assert!(fixture().decrypt(&[3; 32]).is_err());
        let mut changed = fixture();
        changed.key_id = Uuid::nil();
        assert!(changed.decrypt(&[1; 32]).is_err());
    }
}
