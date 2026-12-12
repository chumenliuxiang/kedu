//! Short local cues, independent of the Windows notification sound scheme.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Cue {
    Start,
    End,
    Transition,
}

// Adapted from Qvantor's CC0 notification sounds. See ../sounds/README.md.
#[cfg(any(windows, test))]
fn wave(cue: Cue) -> &'static [u8] {
    match cue {
        Cue::Start => include_bytes!("../sounds/start.wav"),
        Cue::End => include_bytes!("../sounds/end.wav"),
        Cue::Transition => include_bytes!("../sounds/transition.wav"),
    }
}

#[cfg(windows)]
pub(crate) fn play(cue: Cue) -> Result<(), String> {
    use std::sync::Mutex;
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_MEMORY, SND_NODEFAULT, SND_SYNC};

    // A second PlaySound call can otherwise cut off the first, e.g. a preview
    // overlapping a scheduled cue. Only the playback worker should block here.
    static PLAYBACK: Mutex<()> = Mutex::new(());
    let _guard = PLAYBACK.lock().unwrap_or_else(|error| error.into_inner());
    let wav = wave(cue);
    // SAFETY: SND_MEMORY interprets the pointer as RIFF data rather than a
    // string. SND_SYNC keeps the complete buffer alive until playback returns.
    let played = unsafe {
        PlaySoundW(
            wav.as_ptr().cast(),
            std::ptr::null_mut(),
            SND_MEMORY | SND_SYNC | SND_NODEFAULT,
        )
    };
    if played == 0 {
        return Err("Windows 无法播放提示音，请检查音频输出设备。".into());
    }
    Ok(())
}

#[cfg(not(windows))]
pub(crate) fn play(_cue: Cue) -> Result<(), String> {
    Err("当前系统不支持播放提示音。".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_RATE: u32 = 24_000;

    fn samples(wav: &[u8]) -> Vec<i16> {
        wav[44..]
            .chunks_exact(2)
            .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
            .collect()
    }

    #[test]
    fn cues_have_valid_pcm_headers_audible_peaks_and_quiet_edges() {
        for cue in [Cue::Start, Cue::End, Cue::Transition] {
            let wav = wave(cue);
            let word = |at: usize| u32::from_le_bytes(wav[at..at + 4].try_into().unwrap());
            assert_eq!(&wav[..4], b"RIFF");
            assert_eq!(word(4) as usize + 8, wav.len());
            assert_eq!(&wav[8..16], b"WAVEfmt ");
            assert_eq!(word(16), 16);
            assert_eq!(&wav[20..24], &[1, 0, 1, 0]);
            assert_eq!(word(24), SAMPLE_RATE);
            assert_eq!(word(28), SAMPLE_RATE * 2);
            assert_eq!(&wav[32..40], b"\x02\x00\x10\x00data");
            assert_eq!(word(40) as usize + 44, wav.len());
            let pcm = samples(wav);
            let duration = match cue {
                Cue::Start => 970,
                Cue::End => 1160,
                Cue::Transition => 490,
            };
            assert_eq!(pcm.len(), duration * SAMPLE_RATE as usize / 1000);
            assert_eq!(pcm[0], 0);
            assert!(pcm.last().unwrap().unsigned_abs() < 8);
            let peak = pcm.iter().map(|v| v.unsigned_abs()).max().unwrap();
            assert!((3_000..6_000).contains(&peak));

            // Match the loudest 100 ms across the pair and the single handoff.
            let window = SAMPLE_RATE as usize / 10;
            let max_rms = pcm
                .windows(window)
                .step_by(window / 20)
                .map(|part| {
                    let power = part.iter().map(|&v| f64::from(v).powi(2)).sum::<f64>();
                    (power / window as f64).sqrt() / 32768.0
                })
                .fold(0.0, f64::max);
            assert!((0.065..0.08).contains(&max_rms));
        }
    }

    #[test]
    fn start_rises_and_end_falls() {
        for cue in [Cue::Start, Cue::End] {
            let pcm = samples(wave(cue));
            let periods = |ms: usize| {
                let start = ms * SAMPLE_RATE as usize / 1000;
                pcm[start..start + SAMPLE_RATE as usize / 10]
                    .windows(2)
                    .filter(|pair| pair[0] <= 0 && pair[1] > 0)
                    .count()
            };
            let (first, last) = (periods(60), periods(620));
            assert!(first.abs_diff(last) > 10);
            assert_eq!(first < last, cue == Cue::Start);
        }
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "手动试听，会通过当前音频输出设备播放三种提示音"]
    fn play_windows_cues() {
        for cue in [Cue::Start, Cue::Transition, Cue::End] {
            eprintln!("播放提示音 {cue:?}");
            play(cue).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
    }
}
