use clipflow_lib::{media::recorder::CaptureEngine, settings::Settings};

fn main() {
    env_logger::init();
    let mut config = Settings::load().to_recorder_config();
    config.output_dir = std::env::temp_dir().join(format!("clipflow-live-{}", std::process::id()));
    config.output_subfolder = None;
    config.capture_system_audio = true;
    let output_dir = config.output_dir.clone();
    let engine = CaptureEngine::new();
    engine.start(config).expect("start capture");
    std::thread::sleep(std::time::Duration::from_secs(2));
    let initial = engine.stats();
    std::thread::sleep(std::time::Duration::from_secs(3));
    let stats = engine.stats();
    eprintln!("initial = {initial:?}");
    eprintln!("final = {stats:?}");
    let write = engine.flush_to_disk(None);
    engine.stop();
    let write = write.expect("flush replay");
    let data = std::fs::read(&write.path).unwrap();
    #[cfg(windows)]
    let peak = decoded_audio_peak(std::path::Path::new(&write.path));
    std::fs::remove_file(&write.path).unwrap();
    std::fs::remove_dir(output_dir).unwrap();
    assert!(
        stats.ring_frames > initial.ring_frames
            && stats.buffered_seconds > initial.buffered_seconds,
        "expected the video ring to grow"
    );
    assert!(
        stats.audio_packets > initial.audio_packets,
        "expected the audio ring to grow"
    );
    let mut boxes = Vec::new();
    let mut rest = data.as_slice();
    while rest.len() >= 8 {
        let size = u32::from_be_bytes(rest[..4].try_into().unwrap()) as usize;
        assert!((8..=rest.len()).contains(&size));
        boxes.push(&rest[4..8]);
        rest = &rest[size..];
    }
    assert!(
        rest.is_empty()
            && [b"ftyp", b"moov", b"mdat"]
                .iter()
                .all(|kind| boxes.contains(&kind.as_slice()))
    );
    for marker in [b"soun", b"mp4a"] {
        assert!(
            data.windows(4).any(|window| window == marker),
            "missing MP4 audio marker {marker:?}"
        );
    }
    eprintln!("MP4 AAC audio track verified, {} bytes", data.len());
    #[cfg(windows)]
    {
        let peak = peak.expect("decode MP4 audio to PCM");
        eprintln!("Decoded PCM peak: {peak}/32768");
        if std::env::var_os("CLIPFLOW_EXPECT_AUDIBLE_AUDIO").is_some() {
            assert!(peak > 0, "expected to capture audible audio");
        }
    }
}

#[cfg(windows)]
fn decoded_audio_peak(path: &std::path::Path) -> windows::core::Result<u16> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Media::MediaFoundation::*;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        let result = MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET).and_then(|()| {
            let decoded = (|| {
                let path: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
                let reader = MFCreateSourceReaderFromURL(PCWSTR(path.as_ptr()), None)?;
                let audio = MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32;
                reader.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)?;
                reader.SetStreamSelection(audio, true)?;
                let format = MFCreateMediaType()?;
                format.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
                format.SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_PCM)?;
                format.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
                reader.SetCurrentMediaType(audio, None, &format)?;

                let mut peak = 0;
                loop {
                    let mut flags = 0;
                    let mut sample = None;
                    reader.ReadSample(audio, 0, None, Some(&mut flags), None, Some(&mut sample))?;
                    if let Some(sample) = sample {
                        let buffer = sample.ConvertToContiguousBuffer()?;
                        let mut data = std::ptr::null_mut();
                        let mut length = 0;
                        buffer.Lock(&mut data, None, Some(&mut length))?;
                        if length != 0 {
                            let bytes = std::slice::from_raw_parts(data, length as usize);
                            for pair in bytes.chunks_exact(2) {
                                peak =
                                    peak.max(i16::from_le_bytes([pair[0], pair[1]]).unsigned_abs());
                            }
                        }
                        buffer.Unlock()?;
                    }
                    if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
                        return Ok(peak);
                    }
                }
            })();
            let _ = MFShutdown();
            decoded
        });
        CoUninitialize();
        result
    }
}
