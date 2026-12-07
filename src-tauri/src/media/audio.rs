//! WASAPI capture and AAC encoding on the recorder timeline.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;

use parking_lot::Mutex;

use super::recorder::{
    CaptureClock, EncodedPacket, RecorderError, RollingRingBuffer, TrackKind, HNS_PER_SECOND,
};

pub const SAMPLE_RATE: u32 = 48_000;
pub const CHANNELS: u32 = 2;
pub const AAC_BYTES_PER_SECOND: u32 = 24_000; // 192 kbit/s stereo

pub struct AudioCapture {
    stop: Arc<AtomicBool>,
    handles: Vec<std::thread::JoinHandle<()>>,
}

impl AudioCapture {
    /// `status` is the engine's shared audio-error slot: the thread writes the
    /// reason it cannot capture (endpoint busy, AAC missing...) so the UI can
    /// show *why* clips come out without audio instead of guessing.
    pub(super) fn start(
        system: bool,
        mic: bool,
        game_gain: Arc<AtomicU32>,
        mic_gain: Arc<AtomicU32>,
        ring: Arc<Mutex<RollingRingBuffer>>,
        generation: Arc<AtomicU32>,
        status: Arc<Mutex<Option<String>>>,
        sources: Arc<Mutex<Vec<String>>>,
        mic_source: Arc<Mutex<Option<String>>>,
        clock: CaptureClock,
    ) -> Result<Self, RecorderError> {
        let stop = Arc::new(AtomicBool::new(false));
        let mut handles = Vec::new();

        if system || mic {
            let stop_c = Arc::clone(&stop);
            let gg_c = Arc::clone(&game_gain);
            let mg_c = Arc::clone(&mic_gain);
            let ring_c = Arc::clone(&ring);
            let gen_c = Arc::clone(&generation);
            let status_c = Arc::clone(&status);
            let h = std::thread::Builder::new()
                .name("clipflow-audio".into())
                .spawn(move || {
                    imp::run(
                        system,
                        mic,
                        gg_c,
                        mg_c,
                        stop_c,
                        ring_c,
                        gen_c,
                        status_c,
                        sources,
                        mic_source,
                        clock,
                    );
                })
                .map_err(|e| RecorderError::Other(format!("audio thread: {e}")))?;
            handles.push(h);
        }

        Ok(Self { stop, handles })
    }

    pub fn stop(self) {
        self.stop.store(true, Ordering::Release);
        for h in self.handles {
            let _ = h.join();
        }
    }
}

// ---------------------------------------------------------------------------
// Windows implementation
// ---------------------------------------------------------------------------

fn timestamp_frame(qpc_hns: i64, origin_hns: i64) -> i64 {
    ((qpc_hns - origin_hns) as i128 * SAMPLE_RATE as i128).div_euclid(HNS_PER_SECOND as i128) as i64
}

fn channel_weights(channels: usize, mask: u32) -> Vec<[f32; 2]> {
    match channels {
        1 => return vec![[1.0, 1.0]],
        2 if mask == 0 || mask == 3 => return vec![[1.0, 0.0], [0.0, 1.0]],
        _ => {}
    }
    let mask = if mask.count_ones() as usize == channels {
        mask
    } else {
        match channels {
            4 => 0x33,
            6 => 0x3f,
            8 => 0x63f,
            n => 1u32.checked_shl(n as u32).unwrap_or(0).wrapping_sub(1),
        }
    };
    let mut weights: Vec<_> = (0..32)
        .filter(|bit| mask & (1 << bit) != 0)
        .map(|bit| match bit {
            0 => [1.0, 0.0],
            1 => [0.0, 1.0],
            4 | 6 | 9 | 12 | 15 => [0.707, 0.0],
            5 | 7 | 10 | 14 | 17 => [0.0, 0.707],
            2 => [0.707, 0.707],
            _ => [0.5, 0.5],
        })
        .collect();
    weights.resize(channels, [0.5, 0.5]);
    weights
}

fn protect_peak(pair: [f32; 2]) -> [f32; 2] {
    let peak = pair[0].abs().max(pair[1].abs()).max(1.0);
    [pair[0] / peak, pair[1] / peak]
}

struct Resampler {
    rate: i64,
    previous: Option<(u64, [f32; 2])>,
    phase: i64,
    next: i64,
    emitted_until: Option<i64>,
}

impl Resampler {
    fn new(rate: u32) -> Self {
        Self {
            rate: rate as i64,
            previous: None,
            phase: 0,
            next: 0,
            emitted_until: None,
        }
    }

    fn push(
        &mut self,
        position: u64,
        start: i64,
        frames: &[[f32; 2]],
        mut sink: impl FnMut(i64, [f32; 2]),
    ) {
        let timeline_gap = (self.next - start).abs() > SAMPLE_RATE as i64 / 500;
        if self.previous.map_or(true, |(last, _)| last + 1 != position) || timeline_gap {
            self.previous = None;
            self.phase = 0;
            self.next = start;
        }
        let output_rate = SAMPLE_RATE as i64;
        for (offset, &frame) in frames.iter().enumerate() {
            if let Some((_, previous)) = self.previous {
                while self.phase <= output_rate {
                    let t = self.phase as f32 / output_rate as f32;
                    if self.emitted_until.map_or(true, |until| self.next >= until) {
                        sink(
                            self.next,
                            [
                                previous[0] + (frame[0] - previous[0]) * t,
                                previous[1] + (frame[1] - previous[1]) * t,
                            ],
                        );
                        self.emitted_until = Some(self.next + 1);
                    }
                    self.next += 1;
                    self.phase += self.rate;
                }
                self.phase -= output_rate;
            } else {
                if self.emitted_until.map_or(true, |until| self.next >= until) {
                    sink(self.next, frame);
                    self.emitted_until = Some(self.next + 1);
                }
                self.next += 1;
                self.phase = self.rate;
            }
            self.previous = Some((position + offset as u64, frame));
        }
    }
}

#[cfg(all(windows, not(feature = "headless-sim")))]
mod imp {
    use super::*;
    use std::collections::{BTreeMap, BTreeSet};
    use std::time::{Duration, Instant};
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Media::Audio::*;
    use windows::Win32::Media::MediaFoundation::*;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Com::{StructuredStorage::PropVariantToStringAlloc, STGM_READ};

    const PCM: windows::core::GUID =
        windows::core::GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);
    const FLOAT: windows::core::GUID =
        windows::core::GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);

    const MIX_CAPACITY: usize = 65_536;

    struct MixRing {
        slots: Vec<Option<(i64, [f32; 2])>>,
    }

    impl MixRing {
        fn new() -> Self {
            Self { slots: vec![None; MIX_CAPACITY] }
        }

        fn clear(&mut self) {
            self.slots.fill(None);
        }

        fn slot(index: i64) -> usize {
            index as usize & (MIX_CAPACITY - 1)
        }

        fn add(&mut self, index: i64, pair: [f32; 2]) {
            let slot = &mut self.slots[Self::slot(index)];
            match slot {
                Some((stamp, mix)) if *stamp == index => {
                    mix[0] += pair[0];
                    mix[1] += pair[1];
                }
                _ => *slot = Some((index, pair)),
            }
        }

        fn contains(&self, index: i64) -> bool {
            self.slots[Self::slot(index)].is_some_and(|(stamp, _)| stamp == index)
        }

        fn take(&mut self, index: i64) -> [f32; 2] {
            if self.contains(index) {
                self.slots[Self::slot(index)].take().unwrap().1
            } else {
                [0.0; 2]
            }
        }
    }

    #[cfg(test)]
    #[test]
    fn mix_ring_wraps_accumulates_and_clears_consumed_audio() {
        let mut ring = MixRing::new();
        let last = MIX_CAPACITY as i64 - 1;
        ring.add(last, [0.25, 0.5]);
        ring.add(last, [0.5, -0.25]);
        ring.add(last + 1, [0.125, 0.0]);
        assert_eq!(ring.take(0), [0.0, 0.0]);
        assert_eq!(ring.take(last), [0.75, 0.25]);
        assert_eq!(ring.take(last), [0.0, 0.0]);
        assert_eq!(ring.take(last + 1), [0.125, 0.0]);
        ring.add(last + 2, [0.5, 0.5]);
        ring.clear();
        assert_eq!(ring.take(last + 2), [0.0, 0.0]);
    }

    struct Endpoint {
        client: IAudioClient,
        capture: IAudioCaptureClient,
        name: String,
        loopback: bool,
        weights: Vec<[f32; 2]>,
        float: bool,
        bits: u16,
        buffer_ms: u64,
        resampler: Resampler,
        scratch: Vec<[f32; 2]>,
    }

    impl Drop for Endpoint {
        fn drop(&mut self) {
            let _ = unsafe { self.client.Stop() };
        }
    }

    unsafe fn take_string(value: windows::core::PWSTR) -> String {
        let result = value.to_string().unwrap_or_default();
        CoTaskMemFree(Some(value.0.cast()));
        result
    }

    unsafe fn open_endpoint(
        device: &IMMDevice,
        id: &str,
        loopback: bool,
    ) -> windows::core::Result<Endpoint> {
        let name = device
            .OpenPropertyStore(STGM_READ)
            .and_then(|store| store.GetValue(&PKEY_Device_FriendlyName))
            .and_then(|value| PropVariantToStringAlloc(&value))
            .map(|value| take_string(value))
            .unwrap_or_else(|_| id.to_owned());
        let client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
        let mix = client.GetMixFormat()?;
        let wf = mix.read_unaligned();
        let (mask, float, supported_format) = if wf.wFormatTag == 0xfffe && wf.cbSize >= 22 {
            let ext = mix.cast::<WAVEFORMATEXTENSIBLE>();
            let subformat = std::ptr::addr_of!((*ext).SubFormat).read_unaligned();
            let is_float = subformat == FLOAT;
            let is_pcm = subformat == PCM;
            (
                std::ptr::addr_of!((*ext).dwChannelMask).read_unaligned(),
                is_float,
                (is_float && wf.wBitsPerSample == 32)
                    || (is_pcm && matches!(wf.wBitsPerSample, 8 | 16 | 24 | 32)),
            )
        } else {
            let is_float = wf.wFormatTag == 3;
            let is_pcm = wf.wFormatTag == 1;
            (
                0,
                is_float,
                (is_float && wf.wBitsPerSample == 32)
                    || (is_pcm && matches!(wf.wBitsPerSample, 8 | 16 | 24 | 32)),
            )
        };
        if !supported_format || wf.nChannels == 0 || wf.nSamplesPerSec == 0 {
            CoTaskMemFree(Some(mix.cast()));
            return Err(windows::core::Error::from(AUDCLNT_E_UNSUPPORTED_FORMAT));
        }
        let flags = AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
            | if loopback {
                AUDCLNT_STREAMFLAGS_LOOPBACK
            } else {
                0
            };
        // Request a 100 ms shared-mode buffer (~38 KB at 48 kHz stereo) so
        // 16 ms polling has generous jitter headroom without overruns.
        let initialized = client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 1_000_000, 0, mix, None);
        CoTaskMemFree(Some(mix.cast()));
        initialized?;
        let capture = client.GetService()?;
        let buffer_frames = client.GetBufferSize()?;
        let buffer_ms = ((buffer_frames as u64) * 1000 / (wf.nSamplesPerSec as u64).max(1)).max(10);
        let scratch = Vec::with_capacity(buffer_frames as usize);
        client.Start()?;
        Ok(Endpoint {
            client,
            capture,
            loopback,
            float,
            name,
            weights: channel_weights(wf.nChannels as usize, mask),
            bits: wf.wBitsPerSample,
            buffer_ms,
            resampler: Resampler::new(wf.nSamplesPerSec),
            scratch,
        })
    }

    impl Endpoint {
        unsafe fn drain(
            &mut self,
            origin: i64,
            gain: f32,
            mut sink: impl FnMut(i64, [f32; 2]),
        ) -> windows::core::Result<()> {
            while self.capture.GetNextPacketSize()? != 0 {
                let mut data = std::ptr::null_mut();
                let (mut frames, mut flags, mut position, mut qpc) = (0, 0, 0, 0);
                self.capture.GetBuffer(
                    &mut data,
                    &mut frames,
                    &mut flags,
                    Some(&mut position),
                    Some(&mut qpc),
                )?;
                if flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY.0 as u32 != 0 {
                    log::warn!("[clipflow::audio] data discontinuity on {}", self.name);
                    self.resampler.previous = None;
                }
                if flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 == 0 {
                    let silent = data.is_null() || flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
                    let channels = self.weights.len();
                    let bytes = self.bits as usize / 8;
                    self.scratch.clear();
                    self.scratch.extend((0..frames as usize)
                        .map(|frame| {
                            let mut pair = [0.0; 2];
                            if !silent {
                                for (ch, weight) in self.weights.iter().enumerate() {
                                    let sample = data.add((frame * channels + ch) * bytes);
                                    let value = match (self.float, self.bits) {
                                        (true, 32) => sample.cast::<f32>().read_unaligned(),
                                        (false, 8) => (*sample as f32 - 128.0) / 128.0,
                                        (false, 16) => {
                                            sample.cast::<i16>().read_unaligned() as f32 / 32768.0
                                        }
                                        (false, 24) => {
                                            i32::from_le_bytes([
                                                0,
                                                *sample,
                                                *sample.add(1),
                                                *sample.add(2),
                                            ]) as f32
                                                / 2147483648.0
                                        }
                                        (false, 32) => {
                                            sample.cast::<i32>().read_unaligned() as f32
                                                / 2147483648.0
                                        }
                                        _ => 0.0,
                                    };
                                    if value.is_finite() {
                                        pair[0] += value * weight[0];
                                        pair[1] += value * weight[1];
                                    }
                                }
                            }
                            [pair[0] * gain, pair[1] * gain]
                        }));
                    self.resampler.push(
                        position,
                        timestamp_frame(qpc as i64, origin),
                        &self.scratch,
                        &mut sink,
                    );
                }
                self.capture.ReleaseBuffer(frames)?;
            }
            Ok(())
        }
    }

    unsafe fn reconcile(
        endpoints: &mut BTreeMap<String, Endpoint>,
        system: bool,
        mic: bool,
    ) -> windows::core::Result<Option<String>> {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let mut devices = Vec::new();
        let mut error = None;
        if system {
            let collection = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
            for i in 0..collection.GetCount()? {
                devices.push((collection.Item(i)?, true));
            }
        }
        if mic {
            match enumerator.GetDefaultAudioEndpoint(eCapture, eConsole) {
                Ok(device) => devices.push((device, false)),
                Err(e) => error = Some(format!("Default microphone: {e}")),
            }
        }
        let mut active = BTreeSet::new();
        for (device, loopback) in devices {
            let id = take_string(device.GetId()?);
            if active.insert(id.clone()) && !endpoints.contains_key(&id) {
                match open_endpoint(&device, &id, loopback) {
                    Ok(ep) => {
                        endpoints.insert(id, ep);
                    }
                    Err(e) => error = Some(format!("Audio endpoint {id}: {e}")),
                }
            }
        }
        endpoints.retain(|id, _| active.contains(id));
        Ok(error)
    }

    /// Media Foundation AAC encoder MFT wrapper (PCM16 stereo 48 k ➜ AAC-LC).
    struct AacEncoder {
        transform: IMFTransform,
    }

    impl AacEncoder {
        unsafe fn new() -> windows::core::Result<Self> {
            let transform: IMFTransform = CoCreateInstance(
                &AACMFTEncoder,
                None,
                windows::Win32::System::Com::CLSCTX_INPROC_SERVER,
            )?;

            let in_type = MFCreateMediaType()?;
            in_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
            in_type.SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_PCM)?;
            in_type.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, SAMPLE_RATE)?;
            in_type.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, CHANNELS)?;
            in_type.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
            in_type.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, CHANNELS * 2)?;
            in_type.SetUINT32(
                &MF_MT_AUDIO_AVG_BYTES_PER_SECOND,
                SAMPLE_RATE * CHANNELS * 2,
            )?;

            let out_type = MFCreateMediaType()?;
            out_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
            out_type.SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_AAC)?;
            out_type.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, SAMPLE_RATE)?;
            out_type.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, CHANNELS)?;
            out_type.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
            out_type.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, AAC_BYTES_PER_SECOND)?;
            out_type.SetUINT32(&MF_MT_AAC_PAYLOAD_TYPE, 0)?;
            out_type.SetUINT32(&MF_MT_AAC_AUDIO_PROFILE_LEVEL_INDICATION, 0x29)?;

            transform.SetOutputType(0, &out_type, 0)?;
            transform.SetInputType(0, &in_type, 0)?;
            transform.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?;
            transform.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)?;

            Ok(Self { transform })
        }

        unsafe fn encode(
            &self,
            pcm: &[i16],
            pts_hns: i64,
            mut sink: impl FnMut(Vec<u8>, i64, i64),
        ) -> windows::core::Result<()> {
            let bytes = pcm.len() * 2;
            let buffer = MFCreateMemoryBuffer(bytes as u32)?;
            let mut ptr: *mut u8 = std::ptr::null_mut();
            buffer.Lock(&mut ptr, None, None)?;
            std::ptr::copy_nonoverlapping(pcm.as_ptr() as *const u8, ptr, bytes);
            buffer.Unlock()?;
            buffer.SetCurrentLength(bytes as u32)?;

            let duration =
                (pcm.len() as i64 / CHANNELS as i64) * HNS_PER_SECOND / SAMPLE_RATE as i64;
            let sample = MFCreateSample()?;
            sample.AddBuffer(&buffer)?;
            sample.SetSampleTime(pts_hns)?;
            sample.SetSampleDuration(duration)?;
            self.transform.ProcessInput(0, &sample, 0)?;

            loop {
                let mut status = 0u32;
                let info = self.transform.GetOutputStreamInfo(0)?;
                let out_buffer = MFCreateMemoryBuffer(info.cbSize.max(4096))?;
                let out_sample = MFCreateSample()?;
                out_sample.AddBuffer(&out_buffer)?;

                let mut out = [MFT_OUTPUT_DATA_BUFFER {
                    dwStreamID: 0,
                    pSample: std::mem::ManuallyDrop::new(Some(out_sample.clone())),
                    dwStatus: 0,
                    pEvents: std::mem::ManuallyDrop::new(None),
                }];

                let result = self.transform.ProcessOutput(0, &mut out, &mut status);
                let output = std::mem::ManuallyDrop::take(&mut out[0].pSample);
                drop(std::mem::ManuallyDrop::take(&mut out[0].pEvents));
                match result {
                    Ok(()) => {}
                    Err(e) if e.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => return Ok(()),
                    Err(e) => return Err(e),
                }

                let out_sample = output.unwrap_or(out_sample);
                let t = out_sample.GetSampleTime().unwrap_or(pts_hns);
                let d = out_sample.GetSampleDuration().unwrap_or(duration);
                let contiguous = out_sample.ConvertToContiguousBuffer()?;
                let mut p: *mut u8 = std::ptr::null_mut();
                let mut cur = 0u32;
                contiguous.Lock(&mut p, None, Some(&mut cur))?;
                let payload = std::slice::from_raw_parts(p, cur as usize).to_vec();
                let _ = contiguous.Unlock();
                if !payload.is_empty() {
                    sink(payload, t, d);
                }
            }
        }
    }

    pub(super) fn run(
        system: bool,
        mic: bool,
        game_gain: Arc<AtomicU32>,
        mic_gain: Arc<AtomicU32>,
        stop: Arc<AtomicBool>,
        ring: Arc<Mutex<RollingRingBuffer>>,
        generation: Arc<AtomicU32>,
        status: Arc<Mutex<Option<String>>>,
        sources: Arc<Mutex<Vec<String>>>,
        mic_source: Arc<Mutex<Option<String>>>,
        clock: CaptureClock,
    ) {
        unsafe {
            if let Err(e) = CoInitializeEx(None, COINIT_MULTITHREADED).ok() {
                *status.lock() = Some(format!("Audio COM initialization: {e}"));
                return;
            }
            if let Err(e) = MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET) {
                *status.lock() = Some(format!("Audio Media Foundation startup: {e}"));
                CoUninitialize();
                return;
            }
            let mut endpoints = BTreeMap::new();
            let mut encoder = None;
            let mut next_attempt = Instant::now();
            let mut pending = MixRing::new();
            let mut cursor = None;
            let origin = clock.origin_hns();
            let mut gen = generation.load(Ordering::Acquire);

            while !stop.load(Ordering::Acquire) {
                let new_gen = generation.load(Ordering::Acquire);
                if gen != new_gen {
                    gen = new_gen;
                    encoder = None;
                    cursor = None;
                    pending.clear();
                    next_attempt = Instant::now();
                }
                if Instant::now() >= next_attempt {
                    next_attempt = Instant::now() + Duration::from_secs(1);
                    let mut error = reconcile(&mut endpoints, system, mic)
                        .unwrap_or_else(|e| Some(format!("Audio endpoint enumeration: {e}")));
                    if encoder.is_none() && !endpoints.is_empty() {
                        match AacEncoder::new() {
                            Ok(enc) => encoder = Some(enc),
                            Err(e) => error = Some(format!("AAC encoder unavailable: {e}")),
                        }
                    }
                    *status.lock() = error;
                }

                let latest = timestamp_frame(clock.now_hns(), 0);
                // Wait 100 ms for endpoints to deliver data before committing silence.
                let ready = latest - SAMPLE_RATE as i64 / 10;
                if cursor.is_some_and(|start| start < latest - SAMPLE_RATE as i64) {
                    cursor = None;
                    pending.clear();
                    encoder = None;
                }
                let min_frame = cursor.unwrap_or((latest - SAMPLE_RATE as i64 / 5).max(0));
                let game = game_gain.load(Ordering::Acquire) as f32 * 0.001;
                let mic_gain = mic_gain.load(Ordering::Acquire) as f32 * 0.001;
                endpoints.retain(|_, ep| {
                    let gain = if ep.loopback { game } else { mic_gain };
                    let result = ep.drain(origin, gain, |index, pair| {
                        if (min_frame..latest + SAMPLE_RATE as i64 / 10).contains(&index) {
                            pending.add(index, pair);
                        }
                    });
                    if let Err(e) = result {
                        *status.lock() = Some(format!("Audio read from {}: {e}", ep.name));
                        return false;
                    }
                    true
                });
                {
                    let mut names = sources.lock();
                    if !names.iter().map(String::as_str).eq(endpoints
                        .values()
                        .filter(|ep| ep.loopback)
                        .map(|ep| ep.name.as_str()))
                    {
                        *names = endpoints
                            .values()
                            .filter(|ep| ep.loopback)
                            .map(|ep| ep.name.clone())
                            .collect();
                    }
                }
                {
                    let live_mic = endpoints
                        .values()
                        .find(|ep| !ep.loopback)
                        .map(|ep| ep.name.as_str());
                    let mut current_mic = mic_source.lock();
                    if current_mic.as_deref() != live_mic {
                        *current_mic = live_mic.map(str::to_owned);
                    }
                }

                if let Some(enc) = encoder.as_ref().filter(|_| !endpoints.is_empty()) {
                    let mut start = *cursor.get_or_insert_with(|| {
                        (min_frame..ready.max(0))
                            .find(|&index| pending.contains(index))
                            .unwrap_or(ready.max(0))
                    });
                    while start + 1024 <= ready {
                        let mut pcm = [0i16; 2048];
                        for (offset, frame) in pcm.chunks_exact_mut(2).enumerate() {
                            let pair = protect_peak(
                                pending.take(start + offset as i64),
                            );
                            frame[0] = (pair[0] * 32767.0) as i16;
                            frame[1] = (pair[1] * 32767.0) as i16;
                        }
                        let pts = start * HNS_PER_SECOND / SAMPLE_RATE as i64;
                        let result = enc.encode(&pcm, pts, |payload, t, d| {
                            let mut ring = ring.lock();
                            if generation.load(Ordering::Acquire) == gen {
                                ring.push(EncodedPacket {
                                    track: TrackKind::Audio,
                                    data: Arc::from(payload.into_boxed_slice()),
                                    pts_hns: t,
                                    duration_hns: d,
                                    keyframe: true,
                                    generation: gen,
                                });
                            }
                        });
                        if let Err(e) = result {
                            *status.lock() = Some(format!("AAC encode: {e}"));
                            encoder = None;
                            cursor = None;
                            break;
                        }
                        start += 1024;
                        cursor = Some(start);
                    }
                }
                let poll_ms = endpoints
                    .values()
                    .map(|ep| ep.buffer_ms / 3)
                    .min()
                    .unwrap_or(16)
                    .clamp(4, 16);
                std::thread::sleep(Duration::from_millis(poll_ms));
            }
            sources.lock().clear();
            *mic_source.lock() = None;
            drop(endpoints);
            drop(encoder);
            let _ = MFShutdown();
            CoUninitialize();
        }
    }
}

// Non-Windows stub
// ---------------------------------------------------------------------------

#[cfg(any(not(windows), feature = "headless-sim"))]
mod imp {
    use super::*;

    pub(super) fn run(
        _system: bool,
        _mic: bool,
        _game_gain: Arc<AtomicU32>,
        _mic_gain: Arc<AtomicU32>,
        stop: Arc<AtomicBool>,
        ring: Arc<Mutex<RollingRingBuffer>>,
        generation: Arc<AtomicU32>,
        _status: Arc<Mutex<Option<String>>>,
        _sources: Arc<Mutex<Vec<String>>>,
        _mic_source: Arc<Mutex<Option<String>>>,
        _clock: CaptureClock,
    ) {
        // 21.3 ms AAC frames of silence keep the muxer path exercised.
        let frame_hns = 1024 * HNS_PER_SECOND / SAMPLE_RATE as i64;
        let mut pts = 0i64;
        while !stop.load(Ordering::Acquire) {
            ring.lock().push(EncodedPacket {
                track: TrackKind::Audio,
                data: Arc::from(vec![0u8; 384].into_boxed_slice()),
                pts_hns: pts,
                duration_hns: frame_hns,
                keyframe: true,
                generation: generation.load(Ordering::Acquire),
            });
            pts += frame_hns;
            std::thread::sleep(std::time::Duration::from_millis(21));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn surround_mix_preserves_unity_stereo_and_peak_headroom() {
        let weights = channel_weights(8, 0x63f);
        assert_eq!(weights, channel_weights(8, 0));
        for (index, sides) in weights.iter().enumerate() {
            assert!(sides.iter().any(|&gain| gain > 0.0), "channel {index}");
        }
        // Stereo front channels on a 7.1 endpoint stay at unity (0 dB) so stereo
        // apps like Discord are not attenuated by -11 dB.
        assert_eq!(weights[0], [1.0, 0.0]);
        assert_eq!(weights[1], [0.0, 1.0]);
        assert_eq!(weights[6][1], 0.0);
        assert_eq!(weights[7][0], 0.0);
        assert_eq!(protect_peak([0.8, -0.5]), [0.8, -0.5]);
        assert_eq!(protect_peak([0.8 + 0.8, -0.5 - 0.3]), [1.0, -0.5]);
    }

    #[test]
    fn resampling_recovers_from_sustained_clock_lead() {
        let packet: Vec<_> = (0..480).map(|i| [i as f32 / 480.0, 0.0]).collect();
        let mut resampler = Resampler::new(48_000);
        let mut emitted = Vec::new();
        // Packet 0 arrives at frame 500 -> cursor advances to 980.
        resampler.push(0, 500, &packet, |i, v| emitted.push((i, v)));
        assert_eq!(emitted.len(), 480);
        assert_eq!(resampler.next, 980);
        // Packet 1 arrives 120 frames (>2 ms) earlier than expected (clock lead).
        // Resampler realigns once without duplicating already-emitted frames.
        emitted.clear();
        resampler.push(480, 860, &packet, |i, v| emitted.push((i, v)));
        assert_eq!(emitted.first().unwrap().0, 980);
        assert_eq!(emitted.last().unwrap().0, 1339);
        assert_eq!(resampler.next, 1340);
        // Packet 2 continues normally from 1340 with zero dropped or duplicated samples.
        emitted.clear();
        resampler.push(960, 1340, &packet, |i, v| emitted.push((i, v)));
        assert_eq!(emitted.len(), 480);
        assert_eq!(emitted.first().unwrap().0, 1340);
        assert_eq!(emitted.last().unwrap().0, 1819);
    }

    #[test]
    fn resampling_preserves_fractional_phase_across_packets() {
        let input: Vec<_> = (0..442).map(|i| [i as f32, 0.0]).collect();
        let mut resampler = Resampler::new(44_100);
        let mut output = Vec::new();
        resampler.push(0, 200, &input[..173], |i, value| output.push((i, value)));
        resampler.push(173, 388, &input[173..], |i, value| output.push((i, value)));
        assert_eq!(output.len(), 481);
        for (i, (frame, pair)) in output.into_iter().enumerate() {
            assert_eq!(frame, 200 + i as i64);
            assert!((pair[0] - i as f32 * 44_100.0 / 48_000.0).abs() < 0.0001);
        }
    }

    #[test]
    fn wasapi_qpc_is_already_in_hundred_nanosecond_units() {
        let raw_origin = 3_579_545 * 60;
        let origin_hns = raw_origin * HNS_PER_SECOND / 3_579_545;
        assert_eq!(timestamp_frame(origin_hns + 100_000, origin_hns), 480);
        assert_eq!(timestamp_frame(origin_hns - 100_000, origin_hns), -480);
    }
}
