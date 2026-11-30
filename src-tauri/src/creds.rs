use crate::error::{AppError, AppResult};
use keyring::Entry;
use serde::{Deserialize, Serialize};

const SERVICE: &str = "dev.volnei.reviewly";
const ACCOUNT: &str = "github";
const TEAMS_ACCOUNT: &str = "reviewly-teams";
const AI_ACCOUNT: &str = "ai-provider";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredCredentials {
    pub host: String,
    pub token: String,
}

/// Dev-only escape hatch for the macOS keychain prompt.
///
/// Each `tauri dev` rebuild is re-signed with a fresh ad-hoc signature, so the
/// keychain treats it as a new app and re-prompts ("Always Allow" never sticks).
/// In debug builds we let the token come from `REVIEWLY_GH_TOKEN` instead, which
/// bypasses the keychain entirely — no prompt. Release builds always use the
/// keychain. Run dev with, e.g.:
///
/// ```sh
/// REVIEWLY_GH_TOKEN=$(gh auth token) bun tauri dev
/// ```
#[cfg(debug_assertions)]
fn dev_token() -> Option<String> {
    std::env::var("REVIEWLY_GH_TOKEN")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[cfg(not(debug_assertions))]
fn dev_token() -> Option<String> {
    None
}

fn entry() -> AppResult<Entry> {
    Entry::new(SERVICE, ACCOUNT).map_err(AppError::from)
}

fn teams_entry() -> AppResult<Entry> {
    Entry::new(SERVICE, TEAMS_ACCOUNT).map_err(AppError::from)
}

fn with_ai_entry<T>(f: impl FnOnce(Entry) -> AppResult<T>) -> AppResult<T> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    f(Entry::new(SERVICE, AI_ACCOUNT)?)
}

pub fn load_ai_key() -> AppResult<Option<String>> {
    with_ai_entry(|entry| match entry.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.into()),
    })
}

pub fn save_ai_key(key: &str, only_if_missing: bool) -> AppResult<()> {
    let key = key.trim();
    if key.is_empty() {
        return Err(AppError::Other("Enter an API key to save.".into()));
    }
    with_ai_entry(|entry| {
        if only_if_missing {
            match entry.get_password() {
                Ok(_) => return Ok(()),
                Err(keyring::Error::NoEntry) => {}
                Err(error) => return Err(error.into()),
            }
        }
        entry.set_password(key)?;
        Ok(())
    })
}

pub fn delete_ai_key() -> AppResult<()> {
    with_ai_entry(|entry| match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.into()),
    })
}

fn environment_entry(environment_id: &str, key: &str) -> AppResult<Entry> {
    Entry::new(SERVICE, &format!("environment:{environment_id}:{key}")).map_err(AppError::from)
}

pub fn save_environment_value(environment_id: &str, key: &str, value: &str) -> AppResult<()> {
    environment_entry(environment_id, key)?.set_password(value)?;
    Ok(())
}

pub fn load_environment_value(environment_id: &str, key: &str) -> AppResult<Option<String>> {
    match environment_entry(environment_id, key)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.into()),
    }
}

pub fn delete_environment_value(environment_id: &str, key: &str) -> AppResult<()> {
    match environment_entry(environment_id, key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.into()),
    }
}

pub fn save_teams_token(token: &str) -> AppResult<()> {
    teams_entry()?.set_password(token)?;
    Ok(())
}

pub fn load_teams_token() -> AppResult<Option<String>> {
    match teams_entry()?.get_password() {
        Ok(token) => Ok(Some(token)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.into()),
    }
}

pub fn delete_teams_token() -> AppResult<()> {
    match teams_entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.into()),
    }
}

pub fn save_token(host: &str, token: &str) -> AppResult<()> {
    // When a dev token is supplied via env, it's the source of truth — don't
    // touch the keychain (which would re-trigger the prompt).
    if dev_token().is_some() {
        return Ok(());
    }
    let value = serde_json::to_string(&StoredCredentials {
        host: host.into(),
        token: token.into(),
    })
    .map_err(|e| AppError::Other(format!("encode credentials: {e}")))?;
    entry()?.set_password(&value)?;
    Ok(())
}

pub fn load_token() -> AppResult<Option<String>> {
    Ok(load_credentials()?.map(|credentials| credentials.token))
}

pub fn load_credentials() -> AppResult<Option<StoredCredentials>> {
    if let Some(t) = dev_token() {
        let host = std::env::var("REVIEWLY_GH_HOST").unwrap_or_else(|_| "github.com".into());
        return Ok(Some(StoredCredentials { host, token: t }));
    }
    match entry()?.get_password() {
        Ok(s) => Ok(Some(serde_json::from_str(&s).unwrap_or(
            StoredCredentials {
                host: "github.com".into(),
                token: s,
            },
        ))),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub fn delete_token() -> AppResult<()> {
    if dev_token().is_some() {
        return Ok(());
    }
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.into()),
    }
}

pub fn require_token() -> AppResult<String> {
    load_token()?.ok_or(AppError::NotSignedIn)
}
