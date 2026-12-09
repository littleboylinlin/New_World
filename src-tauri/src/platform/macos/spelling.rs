use crate::error;
use objc2_app_kit::NSSpellChecker;
use objc2_foundation::{NSRange, NSString};
use tauri::WebviewWindow;
use tokio::sync::oneshot;

fn valid_word(word: &str) -> bool {
    !word.is_empty()
        && word.len() <= 384
        && !word
            .chars()
            .any(|character| character.is_whitespace() || character.is_control())
}

async fn with_checker<T: Send + 'static>(
    window: &WebviewWindow,
    word: String,
    check: impl FnOnce(&NSSpellChecker, &NSString) -> T + Send + 'static,
) -> Result<T, String> {
    let (send, receive) = oneshot::channel();
    window
        .run_on_main_thread(move || {
            let found = check(
                &NSSpellChecker::sharedSpellChecker(),
                &NSString::from_str(&word),
            );
            let _ = send.send(found);
        })
        .map_err(error)?;
    receive.await.map_err(error)
}

pub async fn suggestions(
    window: &WebviewWindow,
    word: &str,
) -> Result<Option<Vec<String>>, String> {
    if !valid_word(word) {
        return Ok(None);
    }
    with_checker(window, word.to_owned(), |checker, word| {
        let selected = NSRange::new(0, word.length());
        let misspelled = unsafe {
            checker.checkSpellingOfString_startingAt_language_wrap_inSpellDocumentWithTag_wordCount(
                word,
                0,
                None,
                false,
                0,
                std::ptr::null_mut(),
            )
        };
        if misspelled != selected {
            return None;
        }
        let mut corrections = Vec::new();
        if let Some(guesses) = checker
            .guessesForWordRange_inString_language_inSpellDocumentWithTag(selected, word, None, 0)
        {
            for index in 0..guesses.count().min(6) {
                corrections.push(guesses.objectAtIndex(index).to_string());
            }
        }
        Some(corrections)
    })
    .await
}

pub async fn learn(window: &WebviewWindow, word: &str) -> Result<(), String> {
    if !valid_word(word) {
        return Err("Invalid spelling word".into());
    }
    with_checker(window, word.to_owned(), |checker, word| {
        checker.learnWord(word)
    })
    .await
}
