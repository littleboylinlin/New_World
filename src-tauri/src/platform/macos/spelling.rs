use crate::error;
use block2::RcBlock;
use objc2_app_kit::NSSpellChecker;
use objc2_foundation::{
    NSArray, NSOrthography, NSRange, NSString, NSTextCheckingResult, NSTextCheckingType,
};
use std::{ptr::NonNull, sync::Mutex, time::Duration};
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

    let (send, receive) = oneshot::channel();
    let owner = window.clone();
    let word = word.to_owned();
    window
        .run_on_main_thread(move || {
            let input = NSString::from_str(&word);
            let selected = NSRange::new(0, input.length());
            let reply = Mutex::new(Some(send));
            let complete = RcBlock::new(move |
                _: isize,
                results: NonNull<NSArray<NSTextCheckingResult>>,
                _: NonNull<NSOrthography>,
                _: isize,
            | {
                let Some(send) = reply.lock().unwrap().take() else {
                    return;
                };
                // AppKit holds the returned checking results for the duration of this callback.
                let results = unsafe { results.as_ref() };
                if !(0..results.count()).any(|index| {
                    let result = results.objectAtIndex(index);
                    result.resultType() == NSTextCheckingType::Spelling && result.range() == selected
                }) {
                    let _ = send.send(None);
                    return;
                }
                let word = word.clone();
                let _ = owner.run_on_main_thread(move || {
                    let guesses = NSSpellChecker::sharedSpellChecker()
                        .guessesForWordRange_inString_language_inSpellDocumentWithTag(
                            selected, &NSString::from_str(&word), None, 0,
                        );
                    let corrections = guesses.map(|words| {
                        (0..words.count().min(6))
                            .map(|index| words.objectAtIndex(index).to_string())
                            .collect()
                    }).unwrap_or_default();
                    let _ = send.send(Some(corrections));
                });
            });
            // The OS may need to start the spelling service. Let AppKit process events during the check.
            unsafe {
                NSSpellChecker::sharedSpellChecker()
                    .requestCheckingOfString_range_types_options_inSpellDocumentWithTag_completionHandler(
                        &input, selected, NSTextCheckingType::Spelling.bits(), None, 0, Some(&complete),
                    );
            }
        })
        .map_err(error)?;
    match tokio::time::timeout(Duration::from_secs(6), receive).await {
        Ok(result) => result.map_err(error),
        Err(_) => Ok(None),
    }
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
