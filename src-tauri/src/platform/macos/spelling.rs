use crate::error;
use block2::RcBlock;
use objc2_app_kit::NSSpellChecker;
use objc2_foundation::{
    NSArray, NSOrthography, NSRange, NSString, NSTextCheckingResult, NSTextCheckingType,
};
use std::{
    ptr::NonNull,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use tauri::WebviewWindow;
use tokio::sync::oneshot;

static WARMED: AtomicBool = AtomicBool::new(false);

struct CheckOutcome {
    misspelled: Option<Vec<String>>,
    word_count: isize,
    elapsed: Duration,
    timed_out: bool,
}

fn valid_word(word: &str) -> bool {
    !word.is_empty()
        && word.len() <= 384
        && !word
            .chars()
            .any(|character| character.is_whitespace() || character.is_control())
}

fn should_retry_cold_service(
    word: &str,
    warmed: bool,
    word_count: isize,
    elapsed: Duration,
) -> bool {
    (word_count == 0 && word.chars().any(char::is_alphabetic))
        || (!warmed && elapsed >= Duration::from_millis(300))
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

async fn check_once(
    window: &WebviewWindow,
    word: &str,
    timeout: Duration,
) -> Result<CheckOutcome, String> {
    let (send, receive) = oneshot::channel();
    let owner = window.clone();
    let word = word.to_owned();
    let started = Instant::now();
    window
        .run_on_main_thread(move || {
            let input = NSString::from_str(&word);
            let selected = NSRange::new(0, input.length());
            let reply = Mutex::new(Some(send));
            let complete = RcBlock::new(
                move |_: isize,
                      results: NonNull<NSArray<NSTextCheckingResult>>,
                      _: NonNull<NSOrthography>,
                      word_count: isize| {
                    let Ok(mut guard) = reply.lock() else {
                        return;
                    };
                    let Some(send) = guard.take() else {
                        return;
                    };
                    // AppKit holds the returned checking results for the duration of this callback.
                    let results = unsafe { results.as_ref() };
                    if !(0..results.count()).any(|index| {
                        let result = results.objectAtIndex(index);
                        result.resultType() == NSTextCheckingType::Spelling
                            && result.range() == selected
                    }) {
                        let _ = send.send((None, word_count));
                        return;
                    }
                    let word = word.clone();
                    let _ = owner.run_on_main_thread(move || {
                        let guesses = NSSpellChecker::sharedSpellChecker()
                            .guessesForWordRange_inString_language_inSpellDocumentWithTag(
                                selected,
                                &NSString::from_str(&word),
                                None,
                                0,
                            );
                        let corrections = guesses
                            .map(|words| {
                                (0..words.count().min(6))
                                    .map(|index| words.objectAtIndex(index).to_string())
                                    .collect()
                            })
                            .unwrap_or_default();
                        let _ = send.send((Some(corrections), word_count));
                    });
                },
            );
            // The OS may need to start the spelling service. Let AppKit process events during the check.
            unsafe {
                NSSpellChecker::sharedSpellChecker()
                    .requestCheckingOfString_range_types_options_inSpellDocumentWithTag_completionHandler(
                        &input,
                        selected,
                        NSTextCheckingType::Spelling.bits(),
                        None,
                        0,
                        Some(&complete),
                    );
            }
        })
        .map_err(error)?;
    match tokio::time::timeout(timeout, receive).await {
        Ok(result) => {
            let (misspelled, word_count) = result.map_err(error)?;
            Ok(CheckOutcome {
                misspelled,
                word_count,
                elapsed: started.elapsed(),
                timed_out: false,
            })
        }
        Err(_) => Ok(CheckOutcome {
            misspelled: None,
            word_count: 0,
            elapsed: started.elapsed(),
            timed_out: true,
        }),
    }
}

pub async fn suggestions(
    window: &WebviewWindow,
    word: &str,
) -> Result<Option<Vec<String>>, String> {
    if !valid_word(word) {
        return Ok(None);
    }

    let deadline = Instant::now() + Duration::from_secs(12);
    for attempt in 0..3 {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        let outcome = check_once(window, word, remaining.min(Duration::from_secs(6))).await?;
        if outcome.misspelled.is_some() {
            WARMED.store(true, Ordering::Relaxed);
            return Ok(outcome.misspelled);
        }
        if !outcome.timed_out
            && !should_retry_cold_service(
                word,
                WARMED.load(Ordering::Relaxed),
                outcome.word_count,
                outcome.elapsed,
            )
        {
            WARMED.store(true, Ordering::Relaxed);
            return Ok(None);
        }
        if attempt < 2
            && deadline.saturating_duration_since(Instant::now()) > Duration::from_millis(250)
        {
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    }
    Ok(None)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_words_and_detects_cold_spelling_service_retries() {
        assert!(valid_word("recieve"));
        assert!(!valid_word(""));
        assert!(!valid_word("two words"));

        assert!(should_retry_cold_service(
            "recieve",
            false,
            0,
            Duration::from_millis(50)
        ));
        assert!(should_retry_cold_service(
            "recieve",
            false,
            1,
            Duration::from_millis(450)
        ));
        assert!(!should_retry_cold_service(
            "receive",
            true,
            1,
            Duration::from_millis(450)
        ));
        assert!(!should_retry_cold_service(
            "123",
            true,
            0,
            Duration::from_millis(20)
        ));
    }
}
